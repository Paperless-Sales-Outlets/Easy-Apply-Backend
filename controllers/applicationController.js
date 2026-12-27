import { isDbConnected } from '../config/db.js';
import Application from '../models/Application.js';
import { uploadBuffer } from '../services/storageService.js';
import Connection from '../models/Connection.js';
import Customer from '../models/Customer.js';
import Appointment from '../models/Appointment.js';
import SalesOfficerQr from '../models/SalesOfficerQr.js';
import { sendApplicationSubmittedEmail } from '../services/emailService.js';
import { checkOSSFeasibility } from '../services/ossService.js';
import { recordAudit } from '../services/auditService.js';
import { recordConsentAcceptances, registerCustomer } from '../services/consentHubService.js';
import {
  generateAndStoreCustomerApplication,
  getCustomerApplicationPdf,
} from '../services/applicationDocumentService.js';
import { isPhoneAuthorized } from '../middleware/customerAuthMiddleware.js';


// @desc    Submit a new service application
// @route   POST /api/applications
// @access  Private (Customer JWT/Draft Token or Staff)
const uploadBase64Doc = async (dataUrl, fieldName, phone) => {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }
  try {
    const [meta, base64] = dataUrl.split(',');
    const mime = (meta.match(/data:(image\/[a-zA-Z+]+);/) || [])[1] || 'image/jpeg';
    const buf = Buffer.from(base64, 'base64');
    const ext = mime.includes('png') ? '.png' : '.jpg';
    const res = await uploadBuffer({
      buffer: buf,
      originalname: `app-${fieldName}-${phone}${ext}`,
      mimetype: mime,
      folder: 'documents',
      encrypt: true,
    });
    return res.url || res.key || `storage://documents/app-${fieldName}-${phone}${ext}`;
  } catch (err) {
    console.warn(`Upload of ${fieldName} notice:`, err.message);
    // Safe fallback: never save multi-megabyte Base64 strings to PostgreSQL
    return `storage://pending/app-${fieldName}-${phone}.jpg`;
  }
};

export const createApplication = async (req, res, next) => {
  let { serviceType, formData, phone } = req.body;
  const files = req.files || {};
  let consentCodes = [];

  try {
    // Parse formData if received as string
    if (typeof formData === 'string') {
      try {
        formData = JSON.parse(formData);
      } catch {
        res.status(400);
        return next(new Error('Invalid JSON structure in formData'));
      }
    }

    if (!formData || typeof formData !== 'object') {
      res.status(400);
      return next(new Error('Form data object is required'));
    }

    // Extract phone
    const verifiedPhone =
      phone || formData?.phone || formData?.mobileNumber;

    if (!verifiedPhone) {
      res.status(400);
      return next(new Error('Verified phone number is required'));
    }

    if (!isPhoneAuthorized(req, verifiedPhone)) {
      res.status(403);
      return next(new Error('You are not authorized to submit an application for this phone number'));
    }

    const digitsOnly = String(verifiedPhone).replace(/\D/g, '');
    const last9 = digitsOnly.slice(-9);

    // Extract NIC
    let nic = formData?.nic || formData?.NIC || req.body.nic;
    if (!nic) {
      // Try resolving NIC from existing customer
      try {
        const existingCustomer = await Customer.findOne({
          $or: [
            { phone: digitsOnly },
            { phone: last9 },
            { phone: `0${last9}` },
            { phone: `+94${last9}` },
          ],
        }).select('NIC');
        if (existingCustomer?.NIC) nic = existingCustomer.NIC;
      } catch {}
    }

    if (nic && String(nic).startsWith('NIC-')) {
      nic = '';
    }
    const cleanNic = nic ? String(nic).trim().toUpperCase() : '';

    // Consent ticks go to ConsentHub (CMS) only; nothing about them is stored with the application
    consentCodes = Array.isArray(formData.consentsAccepted) ? formData.consentsAccepted : [];
    delete formData.consentsAccepted;

    // Process uploaded files
    const uploadedDocuments = {};

    (Array.isArray(files) ? files : Object.values(files).flat()).forEach((file) => {
      if (!file) return;
      const key = file.fieldname;

      if (file.storageBackend === 'gridfs' && file.id) {
        uploadedDocuments[key] = `gridfs://${file.id}`;
      } else if (file.filename) {
        uploadedDocuments[key] = `/uploads/documents/${file.filename}`;
      }
    });

    if (formData.declarationAccepted === undefined) {
      formData.declarationAccepted = true;
    }
    if (!formData.signature) {
      formData.signature = 'DIGITALLY_VERIFIED_OTP';
    }

    // Sanitize and upload any inline Base64 documents to prevent PostgreSQL database bloat
    const docKeys = [
      'nicFront',
      'nicBack',
      'facePhoto',
      'passportDoc',
      'brcDoc',
      'vatDoc',
      'taxExemptionDoc',
      'signature',
    ];

    for (const key of docKeys) {
      if (formData[key] && typeof formData[key] === 'string' && formData[key].startsWith('data:image/')) {
        formData[key] = await uploadBase64Doc(formData[key], key, verifiedPhone);
      }
    }

    // Merge document references
    formData.documents = {
      ...uploadedDocuments,
      nicFront: uploadedDocuments.nicFront || formData.nicFront || null,
      nicBack: uploadedDocuments.nicBack || formData.nicBack || null,
      facePhoto: uploadedDocuments.facePhoto || formData.facePhoto || null,
      passportDoc: uploadedDocuments.passportDoc || formData.passportDoc || null,
      brcDoc: uploadedDocuments.brcDoc || formData.brcDoc || null,
      vatDoc: uploadedDocuments.vatDoc || formData.vatDoc || null,
      taxExemptionDoc: uploadedDocuments.taxExemptionDoc || formData.taxExemptionDoc || null,
      signature: uploadedDocuments.signature || formData.signature || null,
    };

    let application;
    let attribution = null;

    // MongoDB available
    if (isDbConnected()) {
      // 1. Ensure Customer document exists in database
      try {
        let customerRecord = await Customer.findOne({
          $or: [
            { phone: digitsOnly },
            { phone: last9 },
            { phone: `0${last9}` },
            { phone: `+94${last9}` },
            { phone: `94${last9}` },
            { NIC: cleanNic },
          ],
        });

        const customerName =
          formData.nameFull ||
          formData.fullName ||
          formData.contactName ||
          formData.customerName ||
          'Customer';

        const addressLine = formData.installAddress || formData.address || formData.addressLine1 || '';

        if (!customerRecord) {
          customerRecord = await Customer.create({
            name: customerName,
            phone: digitsOnly,
            role: 'Customer',
            NIC: cleanNic,
            title: formData.title || 'Mr.',
            dob: formData.dob || '',
            gender: formData.gender || 'Male',
            nationality: formData.nationality || 'Sri Lankan',
            contactNumber: formData.contactNumber || formData.mobileNumber || digitsOnly,
            addressLine1: addressLine,
            city: formData.city || '',
            district: formData.district || '',
            postalCode: formData.postalCode || '',
            preferredContact: formData.preferredContact || 'SMS',
          });
        } else {
          // Update address or name if empty
          if (!customerRecord.addressLine1 && addressLine) customerRecord.addressLine1 = addressLine;
          if (!customerRecord.city && formData.city) customerRecord.city = formData.city;
          if (!customerRecord.district && formData.district) customerRecord.district = formData.district;
          if (!customerRecord.postalCode && formData.postalCode) customerRecord.postalCode = formData.postalCode;
          if (!customerRecord.identityDocuments) {
            customerRecord.identityDocuments = {};
          }
          if (formData.documents?.nicFront) customerRecord.identityDocuments.nicFront = formData.documents.nicFront;
          if (formData.documents?.nicBack) customerRecord.identityDocuments.nicBack = formData.documents.nicBack;
          if (formData.documents?.facePhoto) customerRecord.identityDocuments.facePhoto = formData.documents.facePhoto;
          customerRecord.identityDocuments.capturedAt = new Date();

          await customerRecord.save();
        }

        // Attach customer identity documents if not directly provided in current form
        if (customerRecord?.identityDocuments) {
          if (!formData.documents.nicFront && customerRecord.identityDocuments.nicFront) {
            formData.documents.nicFront = customerRecord.identityDocuments.nicFront;
          }
          if (!formData.documents.nicBack && customerRecord.identityDocuments.nicBack) {
            formData.documents.nicBack = customerRecord.identityDocuments.nicBack;
          }
          if (!formData.documents.facePhoto && customerRecord.identityDocuments.facePhoto) {
            formData.documents.facePhoto = customerRecord.identityDocuments.facePhoto;
          }
        }
      } catch (customerErr) {
        console.warn('Auto Customer persistence notice:', customerErr.message);
      }

    // Resolve Sales Officer QR attribution if a tracking token is supplied
    attribution = null;
    const rawCandidateToken =
      req.body.salesTrackingToken ||
      req.body.trackingToken ||
      req.body.salesRef ||
      req.headers['x-sales-ref'] ||
      formData?.salesTrackingToken ||
      formData?.trackingToken ||
      formData?.salesRef;

    if (rawCandidateToken) {
      const candidateToken = String(rawCandidateToken).trim();
      if (isDbConnected()) {
        const qrRecord = await SalesOfficerQr.findOne({
          trackingToken: candidateToken,
          isActive: true,
        }).populate('officer', 'name email employeeNumber role isActive');

        if (!qrRecord || !qrRecord.officer || qrRecord.officer.isActive === false) {
          res.status(400);
          return next(new Error('Invalid or inactive sales tracking token'));
        }

        attribution = {
          officer: qrRecord.officer._id,
          employeeNumber: qrRecord.employeeNumber || qrRecord.officer.employeeNumber,
          officerName: qrRecord.officer.name,
          trackingToken: qrRecord.trackingToken,
          attributedAt: new Date(),
        };
      } else {
        attribution = {
          officer: null,
          employeeNumber: 'OFFLINE_REF',
          officerName: 'Sales Officer',
          trackingToken: candidateToken,
          attributedAt: new Date(),
        };
      }
    }

    // 2. Create Application document
    const isPaid = Boolean(formData.paymentReference);
    application = await Application.create({
      phone: verifiedPhone,
      serviceType,
      formData,
      documents: formData.documents || {},
      nic: cleanNic,
      status: 'pending',
      paymentStatus: isPaid ? 'paid' : 'pending',
      paymentDetails: isPaid
        ? {
            orderId: formData.paymentReference,
            amount:
              formData.paidAmount !== undefined
                ? Number(formData.paidAmount)
                : (formData.product?.installationFee !== undefined
                  ? Number(formData.product.installationFee)
                  : 0),
            currency: 'LKR',
          }
        : undefined,
      completedSale: isPaid,
      completedSaleAt: isPaid ? new Date() : null,
      salesOfficer: attribution ? attribution.officer : null,
      salesOfficerEmployeeNumber: attribution ? attribution.employeeNumber : null,
      salesTrackingToken: attribution ? attribution.trackingToken : null,
      salesAttribution: attribution
        ? {
            officerId: attribution.officer,
            employeeNumber: attribution.employeeNumber,
            officerName: attribution.officerName,
            trackingToken: attribution.trackingToken,
            attributedAt: attribution.attributedAt,
          }
        : undefined,
    });
  }

  // Offline fallback mode
  else {
    const refDigits = Math.floor(
      10000000 + Math.random() * 90000000
    ).toString();

    application = {
      _id: `mock_app_${refDigits}`,
      referenceNumber: `REQ-${refDigits}`,
      serviceType,
      status: 'pending',
      nic,
      formData,
      createdAt: new Date(),
      salesOfficer: attribution ? attribution.officer : null,
      salesOfficerEmployeeNumber: attribution ? attribution.employeeNumber : null,
      salesTrackingToken: attribution ? attribution.trackingToken : null,
      salesAttribution: attribution || null,
    };

    console.log(
      `\n📝 Application submitted in DB Offline mode. Ref: ${application.referenceNumber}\n`
    );
  }

  // Send the accepted consents to ConsentHub (CMS), which identifies the customer by NIC
  if (consentCodes.length && application.nic) {
    const customerId = await registerCustomer({
      nic: application.nic,
      name: formData.nameFull,
      phone: formData.mobileNumber || phone,
      email: formData.email,
    });
    await recordConsentAcceptances(customerId, consentCodes, {
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
      verifiedEmail: req.body.verifiedEmail,
    });
  }

  if (isDbConnected()) {
    await recordAudit({
      req,
      action: 'CREATE',
      module: 'Forms/Requests',
      targetId: application.referenceNumber,
      description: `Submitted ${serviceType} request${attribution ? ` (Attributed to Sales Officer ${attribution.employeeNumber})` : ''}`,
      metadata: {
        serviceType,
        status: application.status,
        salesOfficerEmployeeNumber: attribution ? attribution.employeeNumber : null,
      },
    });
  }

    // ─────────────────────────────────────────────────────────
    // Send application submitted email (non-blocking)
    // ─────────────────────────────────────────────────────────
    (async () => {
      try {
        // 1. Try email in formData
        let emailTo =
          formData?.email ||
          formData?.emailAddress ||
          formData?.customerEmail ||
          null;

        // 2. Try to resolve name from formData
        const customerName =
          formData?.nameFull ||
          formData?.fullName ||
          formData?.customerName ||
          null;

        // 3. Fallback: look up Connection by phone for email
        if (!emailTo && verifiedPhone && isDbConnected()) {
          const conn = await Connection.findOne({ telephone: verifiedPhone }).select('email fullName');
          if (conn?.email) emailTo = conn.email;
        }

        await sendApplicationSubmittedEmail({
          to: emailTo, // falls back to DEMO_CC inside emailService if null
          customerName,
          referenceNumber: application.referenceNumber,
          serviceType,
          phone: verifiedPhone,
          submittedAt: application.createdAt || new Date(),
          requiresPayment: application.paymentStatus === 'pending' && application.status === 'pending payment',
        });
      } catch (emailErr) {
        console.error('[applicationController] Email error:', emailErr.message);
      }
    })();

    // ─────────────────────────────────────────────────────────
    // Automatically generate and store official customer application PDF
    // incorporating Customer Digital Signature and Sales Officer Signature
    // ─────────────────────────────────────────────────────────
    let signedDocMeta = null;
    try {
      signedDocMeta = await generateAndStoreCustomerApplication(application, {
        salesOfficerName: attribution?.officerName,
        salesOfficerEmployeeNumber: attribution?.employeeNumber || application.salesOfficerEmployeeNumber,
      });
    } catch (docErr) {
      console.warn('[applicationController] Notice on auto-generating application PDF:', docErr.message);
    }

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully',

      application: {
        id: application._id || application.id,
        referenceNumber: application.referenceNumber,
        serviceType: application.serviceType,
        status: application.status,
        nic: application.nic,
        documents: application.formData?.documents,
        customerApplicationPdf: signedDocMeta?.url || `/uploads/applications/Application_${application.referenceNumber}.pdf`,
        certificateId: signedDocMeta?.certificateId,
        createdAt: application.createdAt,
      },

    });


  } catch (error) {
    next(error);
  }
};



// @desc    List applications submitted for a verified phone number
// @route   GET /api/applications/by-phone?phone=xxx
// @access  Public
export const getApplicationsByPhone = async (req, res, next) => {

  const { phone } = req.query;

  if (!phone) {
    res.status(400);
    return next(new Error('Phone number is required'));
  }

  if (!isPhoneAuthorized(req, phone)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: 'You can only view applications for your own phone number',
    });
  }

  const digitsOnly = String(phone).replace(/\D/g, '');
  const last9 = digitsOnly.slice(-9);

  try {
    const applications = await Application.find({
      $or: [
        { phone: phone },
        { phone: digitsOnly },
        { phone: `0${last9}` },
        { 'formData.mobileNumber': digitsOnly },
        { 'formData.mobileNumber': `0${last9}` },
      ],
    })
      .sort({ createdAt: -1 })
      .select('referenceNumber serviceType status createdAt formData notes');

    res.status(200).json({
      success: true,
      applications: applications.map((app) => ({
        referenceNumber: app.referenceNumber,
        serviceType: app.serviceType,
        status: app.status,
        createdAt: app.createdAt,
        formData: app.formData,
        adminComments: app.notes ? [{ text: app.notes }] : [],
      })),
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Public status check using reference number
// @route   GET /api/applications/check-status
// @access  Public
export const checkApplicationStatus = async (req, res, next) => {

  const { ref } = req.query;


  try {

    const application = await Application.findOne({
      referenceNumber: ref,
    }).populate('actionedBy', 'name email role');


    if (!application) {
      res.status(404);
      return next(
        new Error(
          'No application found with this reference number. Please check and try again.'
        )
      );
    }

    // Look up any scheduled installation appointment
    const appointment = await Appointment.findOne({
      $or: [
        { referenceNumber: application.referenceNumber },
        { applicationId: application._id },
      ],
    }).lean();

    res.status(200).json({
      success: true,
      referenceNumber: application.referenceNumber,
      status: application.status,
      serviceType: application.serviceType,
      customerName: application.formData?.nameFull || application.formData?.contactName || application.formData?.fullName || '',
      telephone: application.phone || '',
      notes: application.notes || '',
      formData: application.formData || {},
      officeFields: application.officeFields || {},
      appointment: appointment
        ? {
            scheduledAt: appointment.scheduledAt,
            timeSlot: appointment.timeSlot,
            dispatchId: appointment.dispatchId,
            status: appointment.status,
            landmarkNotes: appointment.landmarkNotes,
            feedback: appointment.feedback || null,
          }
        : application.officeFields?.appointmentDate
        ? {
            scheduledAt: application.officeFields.appointmentDate,
            timeSlot: 'Morning (08.30 AM - 12.00 PM)',
            dispatchId: 'OPMC-JOB-DISPATCH',
            status: 'scheduled',
          }
        : null,

      feedback: application.formData?.installationReview || appointment?.feedback || null,
      actionedBy: application.actionedBy
        ? {
            _id: application.actionedBy._id,
            name: application.actionedBy.name,
            email: application.actionedBy.email,
            role: application.actionedBy.role,
          }
        : null,
      actionedAt: application.actionedAt || null,
      createdAt: application.createdAt,
    });
  } catch (error) {
    next(error);
  }


};



// @desc    Lookup connection by phone number
// @route   GET /api/applications/lookup-connection
// @access  Public
export const lookupConnection = async (req, res, next) => {
  const { phone } = req.query;

  const digitsOnly = String(phone || '').replace(/\D/g, '');
  const last9 = digitsOnly.slice(-9);

  try {
    const connections = await Connection.find({
      $or: [
        { telephone: phone },
        { telephone: digitsOnly },
        { telephone: `0${last9}` },
        { accountNo: phone },
        { contactNo: phone },
        { contactNo: digitsOnly },
        { contactNo: `0${last9}` },
      ]
    });

    if (connections && connections.length > 0) {
      return res.status(200).json({
        success: true,
        data: connections,
      });
    }

    res.status(404);

    return next(
      new Error(
        'Connection not found for this telephone number.'
      )
    );


  } catch (error) {

    next(error);

  }

};



// @desc    Lookup customer current package information by phone number (BRD 5.6)
// @route   GET /api/applications/lookup-package?phone=
// @access  Public
export const lookupPackage = async (req, res, next) => {
  const { phone } = req.query;

  if (!phone) {
    res.status(400);
    return next(new Error('Telephone number (phone) parameter is required.'));
  }

  const cleanPhone = phone.replace(/\D/g, '');
  const last9 = cleanPhone.slice(-9);

  try {
    let connection = null;

    if (isDbConnected()) {
      connection = await Connection.findOne({
        $or: [
          { telephone: phone },
          { telephone: cleanPhone },
          { telephone: `0${last9}` },
          { accountNo: phone },
          { contactNo: phone },
          { contactNo: cleanPhone },
          { contactNo: `0${last9}` },
        ],
      });
    }

    if (connection) {
      return res.status(200).json({
        success: true,
        data: {
          telephone: connection.telephone,
          accountNo: connection.accountNo,
          customerName: connection.fullName,
          nic: connection.nic,
          contactNo: connection.contactNo,
          packageName: connection.packageName,
          currentPackage: connection.packageName,
          speed: connection.speed,
          monthlyPrice: connection.monthlyPrice,
          activationDate: connection.createdAt
            ? connection.createdAt.toISOString().split('T')[0]
            : null,
          status: connection.status,
        },
      });
    }

    return res.status(200).json({
      success: false,
      data: null,
      message: 'No customer found for this telephone number.',
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Check loop availability and OSS service feasibility for installation address/city

// @route   POST /api/applications/check-loop
// @access  Public
export const checkLoopAvailability = async (req, res, next) => {
  try {
    const { address, city, district, latitude, longitude, requestedProduct } = req.body;

    const ossResult = checkOSSFeasibility({
      address,
      city,
      district,
      latitude,
      longitude,
      requestedProduct,
    });


    return res.status(200).json({
      success: true,
      available: ossResult.available,
      overallStatus: ossResult.overallStatus,
      message: ossResult.available
        ? 'OSS network feasibility verified successfully.'
        : 'Service currently unavailable at this exact location.',
      coverage: {
        area: city || district || ossResult.location?.servingExchange?.name || 'Service Area',
        loopStatus: ossResult.fibre?.available ? 'AVAILABLE' : (ossResult.lte?.available ? 'LTE_ONLY' : 'UNAVAILABLE'),
        estimatedProvisionDays: ossResult.fibre?.available ? 3 : 1,
      },
      ...ossResult,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Download or view official digitally signed customer application PDF
// @route   GET /api/applications/by-ref/:ref/pdf or GET /api/applications/:id/pdf
// @access  Public
export const downloadCustomerApplicationPdf = async (req, res, next) => {
  const target = req.params.ref || req.params.id;
  if (!target) {
    res.status(400);
    return next(new Error('Application reference number or ID is required'));
  }

  try {
    const { buffer, fileName, ownerPhone } = await getCustomerApplicationPdf(target);
    if (!req.isStaff && !isPhoneAuthorized(req, ownerPhone)) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'You are not authorized to access this application document',
      });
    }
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${fileName}"`,
      'Content-Length': buffer.length,
      'Cache-Control': 'private, max-age=60',
    });
    return res.status(200).send(buffer);
  } catch (err) {
    console.error('[applicationController] PDF download error:', err.message);
    res.status(404);
    return next(new Error('Application document not found or could not be generated'));
  }
};
