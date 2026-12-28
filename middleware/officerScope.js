/**
 * What a Sales Officer may see in the admin pages: only applications that came through
 * their own QR code. Admins and other staff are not limited.
 */
import Application from '../models/admin/applicationModel.js';
import { isSalesOfficerRole } from '../services/salesTrackingService.js';

export const isSalesOfficer = (user) => isSalesOfficerRole(user?.role);

/** Query filter for the officer's own applications (the same match My Dashboard uses). */
export const ownApplications = (user) => {
  const branches = [{ salesOfficer: user._id }];
  // Without this guard a missing number would match every application that has no officer.
  if (user.employeeNumber) branches.push({ salesOfficerEmployeeNumber: user.employeeNumber });
  return { $or: branches };
};

/** For pages that Sales Officers don't get at all. */
export const refuseSalesOfficers = (req, res, next) => {
  if (!isSalesOfficer(req.user)) return next();
  res.status(403);
  return next(new Error('You do not have access to this module'));
};

/** For routes on one application (:id). Someone else's application is answered as not found. */
export const requireOwnApplication = async (req, res, next) => {
  try {
    if (!isSalesOfficer(req.user)) return next();
    if (await Application.countDocuments({ _id: req.params.id, ...ownApplications(req.user) })) return next();
    res.status(404);
    return next(new Error('Application not found'));
  } catch (error) {
    return next(error);
  }
};
