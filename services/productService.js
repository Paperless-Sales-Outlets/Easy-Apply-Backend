import Product from '../models/Product.js';
import { demoProducts, seedProducts } from '../seedProducts.js';
import dotenv from 'dotenv';
import { AppError } from '../middleware/errorHandler.js';

/**
 * Product Service Layer
 * Handles all product-related business logic
 */

// In-memory token cache for Product Hub
let cachedProductHubToken = null;
let tokenExpiresAt = 0;

/**
 * Automatically retrieves or refreshes the Product Hub JWT token using service credentials.
 */
export const getProductHubToken = async (forceRefresh = false) => {
  dotenv.config({ override: true });

  const authUrl = process.env.PRODUCT_HUB_AUTH_URL || 'https://dpdlab1.slt.lk:703/api/users/login';
  const email = process.env.PRODUCT_HUB_EMAIL || 'user@slt.com';
  const password = process.env.PRODUCT_HUB_PASSWORD || 'User@12345';
  const staticToken = process.env.PRODUCT_HUB_TOKEN || process.env.REACT_APP_PRODUCT_HUB_TOKEN;

  const now = Date.now();
  if (!forceRefresh && cachedProductHubToken && tokenExpiresAt > now + 60 * 1000) {
    return cachedProductHubToken;
  }

  try {
    console.log(`\x1b[36m[Product Hub Auth]\x1b[0m Authenticating with \x1b[33m${authUrl}\x1b[0m as \x1b[35m${email}\x1b[0m ...`);
    const res = await fetch(authUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      console.warn(`\x1b[31m[Product Hub Auth] Login failed (Status: ${res.status} ${res.statusText})\x1b[0m`);
      return staticToken || null;
    }

    const data = await res.json();
    const token = data.token || data.accessToken || data.jwt;

    if (token) {
      cachedProductHubToken = token;
      try {
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString('utf8'));
        tokenExpiresAt = payload.exp ? payload.exp * 1000 : now + 24 * 60 * 60 * 1000;
      } catch {
        tokenExpiresAt = now + 24 * 60 * 60 * 1000;
      }
      console.log(`\x1b[32m[Product Hub Auth] Token retrieved & cached successfully!\x1b[0m (Valid until ${new Date(tokenExpiresAt).toLocaleTimeString()})`);
      return token;
    }

    return staticToken || null;
  } catch (err) {
    console.warn(`\x1b[31m[Product Hub Auth] Error acquiring token:\x1b[0m`, err.message);
    return staticToken || null;
  }
};

/**
 * Fetches and normalizes live templates from Product Info Hub API
 */
export const fetchLiveProductHubTemplates = async () => {
  dotenv.config({ override: true });
  const hubUrl = process.env.PRODUCT_HUB_URL || process.env.REACT_APP_PRODUCT_HUB_URL || 'https://dpdlab1.slt.lk:703/public-api/v1/products';

  if (!hubUrl) return null;

  let token = hubUrl.includes('/public-api/') ? null : await getProductHubToken();
  const startTime = Date.now();
  console.log(`\x1b[36m[Product Hub API]\x1b[0m Connecting to: \x1b[33m${hubUrl}\x1b[0m ...`);

  try {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res = await fetch(hubUrl, {
      headers,
      signal: AbortSignal.timeout(6000),
    });

    // If unauthorized / token expired, refresh token and retry once
    if (res.status === 401) {
      console.warn(`\x1b[33m[Product Hub API] Received 401 Unauthorized. Refreshing token & retrying...\x1b[0m`);
      token = await getProductHubToken(true);
      if (token) {
        res = await fetch(hubUrl, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        });
      }
    }

    const elapsed = Date.now() - startTime;

    if (!res.ok) {
      console.warn(`\x1b[31m[Product Hub API] Connection Failed (Status: ${res.status} ${res.statusText})\x1b[0m`);
      return null;
    }

    const json = await res.json();
    const rawItems = json.items || json.data || (Array.isArray(json) ? json : []);

    // The hub pages its list (default 20, max 100 per page); pull the rest by offset.
    const total = json.pagination?.total || 0;
    while (Array.isArray(rawItems) && rawItems.length > 0 && rawItems.length < total) {
      const pageUrl = new URL(hubUrl);
      pageUrl.searchParams.set('limit', '100');
      pageUrl.searchParams.set('offset', String(rawItems.length));
      const pageRes = await fetch(pageUrl, {
        headers: token ? { Accept: 'application/json', Authorization: `Bearer ${token}` } : { Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      const pageItems = pageRes.ok ? (await pageRes.json()).items || [] : [];
      if (pageItems.length === 0) break;
      rawItems.push(...pageItems);
    }

    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      console.warn(`\x1b[33m[Product Hub API] Connected (${elapsed}ms) but 0 templates found.\x1b[0m`);
      return null;
    }

    // Helper: Normalize single product node
    const normalizeProductNode = (t, parentCategory, parentInstallationFee = null) => {
      const fv = t.fieldValues || {};
      const dataObj = t.data || {};
      const attr = t.attributes || {};

      const name = t.productName || t.name || dataObj.productName || 'SLT Package';
      const rawPrice = t.monthlyPrice || t.price || dataObj.monthlyPrice || dataObj.price || fv['Monthly Rental'] || fv['Package Monthly Rental'] || attr['Monthly Rental'] || attr.price;
      let price = Number(rawPrice) || 0;

      // Category detection with parent hierarchy awareness
      const contextStr = `${parentCategory || ''} ${t.category || ''} ${dataObj.category || ''} ${name}`.toLowerCase();
      let category = 'Broadband';
      if (contextStr.includes('peo') || contextStr.includes('tv')) {
        category = 'PEO TV';
      } else if (contextStr.includes('voice') || contextStr.includes('megaline') || contextStr.includes('phone')) {
        category = 'Voice';
      } else if (contextStr.includes('lte') || contextStr.includes('4g')) {
        category = 'LTE Broadband';
      } else if (contextStr.includes('adsl')) {
        category = 'ADSL Broadband';
      } else if (contextStr.includes('fibre') || contextStr.includes('fiber') || contextStr.includes('broadband')) {
        category = 'Fibre Broadband';
      } else if (parentCategory) {
        category = parentCategory;
      }

      // Fallback tariff pricing for PEO TV if price was 0 or unassigned
      if (price === 0 && category === 'PEO TV') {
        const lowerName = name.toLowerCase();
        if (lowerName.includes('silver plus')) price = 1375;
        else if (lowerName.includes('silver')) price = 1125;
        else if (lowerName.includes('family')) price = 1625;
        else if (lowerName.includes('entertainment')) price = 1875;
        else if (lowerName.includes('gold')) price = 2100;
        else if (lowerName.includes('titanium')) price = 3890;
        else if (lowerName.includes('starter') || lowerName.includes('basic')) price = 1490;
      }

      // Resolve installation fee: check child node first, then inherit from parent, fallback to 0 (free)
      const rawInstFee =
        dataObj['Installation Charge'] ??
        dataObj['Installation Fee'] ??
        dataObj.installationFee ??
        dataObj.installation_fee ??
        fv['Installation Charge'] ??
        fv['Installation Fee'] ??
        fv.installationFee ??
        attr['Installation Charge'] ??
        attr['Installation Fee'] ??
        attr.installationFee ??
        t.installationFee ??
        t.installation_fee;

      let installationFee = 0;
      if (rawInstFee !== undefined && rawInstFee !== null && String(rawInstFee).trim() !== '') {
        installationFee = Number(rawInstFee) || 0;
      } else if (parentInstallationFee !== undefined && parentInstallationFee !== null && String(parentInstallationFee).trim() !== '') {
        installationFee = Number(parentInstallationFee) || 0;
      } else {
        installationFee = 0; // If no installation fee from API, keep as free installation
      }

      // Speed detection
      const speedStr = dataObj['Download Speed'] || t.speed;
      const speedMatch = speedStr ? speedStr : name.match(/(\d+)\s*(?:mbps|gbps)/i)?.[0];
      const speed = speedMatch ? (speedMatch.includes('Mbps') || speedMatch.includes('Gbps') ? speedMatch : `${speedMatch} Mbps`) : (category === 'PEO TV' ? 'HD TV' : category === 'Voice' ? 'Voice' : null);

      // Resolve Product Info Hub image (direct image, productImages, or Image-typed fieldValues)
      const fvImageEntry = Object.values(fv).find(
        (v) => v && typeof v === 'object' && v.url && (v.kind === 'Image' || String(v.mimeType || '').startsWith('image/'))
      );
      const rawImg =
        t.image ||
        dataObj.image ||
        t.bannerUrl ||
        t.imageUrl ||
        t.productImages?.[0]?.url ||
        (typeof t.productImages?.[0] === 'string' ? t.productImages[0] : '') ||
        fv['Image']?.url ||
        fv['Image 2']?.url ||
        fvImageEntry?.url ||
        '';
      const img = rawImg && rawImg.startsWith('/') ? `https://dpdlab1.slt.lk:703${rawImg}` : rawImg;

      // Description & Features
      const description = t.description || dataObj.description || '';

      const features = [];
      if (t.features && typeof t.features === 'object' && !Array.isArray(t.features)) {
        if (t.features['No of Channels']) {
          features.push(`${t.features['No of Channels']}+ Live TV Channels`);
        }
      }
      if (speed && speed !== 'Voice' && speed !== 'HD TV') features.push(`Download Speed: ${speed}`);
      if (dataObj['Upload Speed']) features.push(`Upload Speed: ${dataObj['Upload Speed']}`);
      if (dataObj['Data Allowance']) features.push(`Data Allowance: ${dataObj['Data Allowance']}`);
      if (dataObj['Router Model']) features.push(`Router: ${dataObj['Router Model']}`);
      if (category === 'PEO TV') {
        features.push('Live HD Channels', '7-Day Catch-up TV', 'Rewind & Pause Live TV');
      } else if (category === 'Voice') {
        features.push('Unlimited Local SLT Calls', 'Crystal Clear Voice Quality', 'Free Caller ID');
      }
      if (t.description && t.description.trim()) {
        features.push(t.description.trim());
      }
      if (features.length === 0) {
        features.push('High Reliability SLT Network', 'Unlimited Entertainment & Connectivity', '24/7 SLTMobitel Support');
      }

      const id = t._id || t.id || t.templateID || `slt-${Math.random().toString(36).substring(2, 9)}`;

      return {
        _id: id,
        id: id,
        productId: id,
        productCode: `SLT-${name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`,
        name,
        productName: name,
        description,
        category,
        speed,
        monthlyPrice: price,
        price,
        installationFee,
        availableQuantity: 999,
        popular: price > 3500 || name.toLowerCase().includes('gold') || name.toLowerCase().includes('family'),
        // Hub marks drafts/QA entries "InDesign"; only Active/Launched offerings are sellable.
        status: ['active', 'launched'].includes(String(t.productStatus || t.lifecycleStatus || 'active').toLowerCase()) ? 'active' : 'inactive',
        image: img,
        bannerUrl: img,
        features: [...new Set(features)].slice(0, 5),
        categoryPath: Array.isArray(t.categoryPath) ? t.categoryPath : [],
        tmfOffering: t['@type'] === 'ProductOffering' ? t : undefined,
      };
    };

    // Helper: Recursively flatten arbitrary tree hierarchy
    const flattenHierarchy = (nodes, parentCategory = null, parentInstallationFee = null) => {
      if (!Array.isArray(nodes) || nodes.length === 0) return [];
      const results = [];

      for (const item of nodes) {
        const t = item.template || item;
        const nodeName = t.productName || t.name || t.data?.productName || 'SLT Package';
        const currentCategory = parentCategory || nodeName;
        const hasChildren = Array.isArray(item.children) && item.children.length > 0;
        const rawPrice = t.monthlyPrice || t.price || t.data?.monthlyPrice || t.data?.price || t.fieldValues?.['Monthly Rental'];
        const hasValidPrice = rawPrice !== null && rawPrice !== undefined && rawPrice !== '' && Number(rawPrice) > 0;

        // Check if this node specifies an installation fee that children could inherit
        const fv = t.fieldValues || {};
        const dataObj = t.data || {};
        const attr = t.attributes || {};
        const rawNodeFee =
          dataObj['Installation Charge'] ??
          dataObj['Installation Fee'] ??
          dataObj.installationFee ??
          dataObj.installation_fee ??
          fv['Installation Charge'] ??
          fv['Installation Fee'] ??
          attr['Installation Charge'] ??
          attr['Installation Fee'] ??
          t.installationFee ??
          t.installation_fee;

        const effectiveParentFee =
          rawNodeFee !== undefined && rawNodeFee !== null && String(rawNodeFee).trim() !== ''
            ? Number(rawNodeFee)
            : parentInstallationFee;

        if (hasChildren) {
          // Recurse into children passing current node category and installation fee
          const childProducts = flattenHierarchy(item.children, currentCategory, effectiveParentFee);
          results.push(...childProducts);

          // If the parent node itself is also a purchasable standalone product, include it
          if (hasValidPrice) {
            results.push(normalizeProductNode(t, currentCategory, parentInstallationFee));
          }
        } else {
          // Leaf product node
          results.push(normalizeProductNode(t, currentCategory, parentInstallationFee));
        }
      }

      return results;
    };

    const flattenedProducts = flattenHierarchy(rawItems);

    console.log(`\x1b[32m[Product Hub API] Connected Successfully!\x1b[0m Parsed \x1b[1m${flattenedProducts.length} live products\x1b[0m from hierarchy in \x1b[33m${elapsed}ms\x1b[0m (from ${rawItems.length} root categories)`);

    return flattenedProducts;
  } catch (err) {
    console.warn(`\x1b[31m[Product Hub API] Live fetch error: ${err.message}\x1b[0m`);
    return null;
  }
};

/**
 * Get all products with pagination, sorting, and filtering
 */
export const getAllProducts = async (options = {}) => {
  const {
    page = 1,
    limit = 50,
    category,
    status = 'active',
    sortBy = 'createdAt',
    sortOrder = 'desc',
    search,
    maxPrice,
  } = options;

  const hubUrl = process.env.PRODUCT_HUB_URL || process.env.REACT_APP_PRODUCT_HUB_URL || 'https://dpdlab1.slt.lk:703/public-api/v1/products';

  // 1. Fetch live templates strictly from Product Hub API
  const liveHubProducts = await fetchLiveProductHubTemplates();
  let candidateProducts = [];

  if (liveHubProducts && liveHubProducts.length > 0) {
    const validLive = liveHubProducts.filter(
      // Hub offerings don't carry prices yet, so don't require one; drafts are dropped by status below.
      // Customer Equipment (ONTs, set-top boxes) ships with a connection; it isn't a package.
      (p) => !p.name?.toLowerCase().includes('test') && !p.categoryPath?.includes('Customer Equipment')
    );
    candidateProducts.push(...validLive);
  }

  if (candidateProducts.length > 0) {
    let filtered = candidateProducts;

    if (status && status !== 'all') {
      filtered = filtered.filter((p) => p.status === status);
    }
    if (category && category !== 'All Products') {
      const cleanCat = category.replace('-', ' ').toLowerCase();
      filtered = filtered.filter((p) => p.category?.toLowerCase().includes(cleanCat));
    }
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.name?.toLowerCase().includes(q) ||
          p.description?.toLowerCase().includes(q) ||
          p.category?.toLowerCase().includes(q) ||
          p.speed?.toLowerCase().includes(q)
      );
    }
    if (maxPrice) {
      filtered = filtered.filter((p) => p.monthlyPrice <= Number(maxPrice));
    }

    const startIndex = (page - 1) * limit;
    const paginated = filtered.slice(startIndex, startIndex + Number(limit));

    // The list endpoint has no specs; card bullets come from each offering's hub fixed fields
    // (details are cached 10 min). Provider/country/currency/hotline are the same on every product.
    const GENERIC_FIELDS = ['Service Provider', 'Country', 'Currency', 'Support Hotline'];
    const withSpecs = await Promise.all(paginated.map(async (p) => {
      const details = await fetchProductDetailsFromHub(p.id);
      const specs = (details?.product?.fixedFields || [])
        .filter((f) => f?.name && f.value && !GENERIC_FIELDS.includes(f.name))
        .map((f) => `${f.name}: ${f.value}`);
      return specs.length > 0 ? { ...p, features: specs } : p;
    }));

    return {
      products: withSpecs,
      source: liveHubProducts && liveHubProducts.length > 0 ? 'LIVE_PRODUCT_HUB' : 'LOCAL_DATABASE',
      hubUrl,
      pagination: {
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        total: filtered.length,
      },
    };
  }

  // Product Hub unreachable or empty — serve the locally seeded catalogue instead of failing
  const query = {};
  if (status && status !== 'all') query.status = status;
  if (category && category !== 'All Products') {
    query.category = { $regex: new RegExp(`^${category.replace('-', ' ')}`, 'i') };
  }
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const pageSize = Math.max(1, parseInt(limit, 10) || 50);

  let products = [];
  let total = 0;

  try {
    const [dbProducts, dbTotal] = await Promise.all([
      Product.find(query)
        .sort({ [sortBy]: sortOrder === 'asc' ? 1 : -1 })
        .skip((pageNum - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Product.countDocuments(query),
    ]);
    products = dbProducts || [];
    total = dbTotal || 0;
  } catch (dbErr) {
    console.warn('[Product Service] DB query error on products table:', dbErr.message);
  }

  // If local database table products is empty, serve demoProducts and trigger auto-seed
  if (!products || products.length === 0) {
    console.warn('[Product Service] No products found in database table products. Serving local demo products fallback.');
    let filteredDemo = demoProducts;
    if (status && status !== 'all') {
      filteredDemo = filteredDemo.filter((p) => p.status === status);
    }
    if (category && category !== 'All Products') {
      const cleanCat = category.replace('-', ' ').toLowerCase();
      filteredDemo = filteredDemo.filter((p) => (p.category || '').toLowerCase().includes(cleanCat));
    }
    if (search) {
      const q = search.toLowerCase();
      filteredDemo = filteredDemo.filter(
        (p) =>
          p.name?.toLowerCase().includes(q) ||
          p.description?.toLowerCase().includes(q) ||
          p.category?.toLowerCase().includes(q) ||
          p.speed?.toLowerCase().includes(q)
      );
    }
    if (maxPrice) {
      filteredDemo = filteredDemo.filter((p) => (p.monthlyPrice || p.price || 0) <= Number(maxPrice));
    }

    const startIndex = (pageNum - 1) * pageSize;
    products = filteredDemo.slice(startIndex, startIndex + pageSize);
    total = filteredDemo.length;

    // Auto-seed in the background to re-populate the products table
    seedProducts().catch((seedErr) =>
      console.warn('[Product Service] Background seed failed:', seedErr.message)
    );
  }

  return {
    products,
    source: 'LOCAL_DATABASE',
    hubUrl,
    pagination: { page: pageNum, limit: pageSize, total },
  };
};

/**
 * Get a single product by ID
 */
export const getProductById = async (id) => {
  let product = null;
  try {
    product = await Product.findById(id);
    if (!product) {
      product = await Product.findOne({ productId: id });
    }
  } catch (err) {
    // continue
  }
  if (!product) {
    const demo = demoProducts.find(
      (p) => String(p.id) === String(id) || String(p.productId) === String(id) || String(p.productCode) === String(id)
    );
    if (demo) product = demo;
  }
  if (!product) {
    throw new AppError('Product not found', 404);
  }
  return product;
};

/**
 * Check if product exists and has sufficient stock
 */
export const checkProductAvailability = async (productId) => {
  let product = null;

  // 1. Try local DB first (safe lookup)
  try {
    product = await Product.findById(productId);
    if (!product) {
      product = await Product.findOne({ productId });
    }
  } catch (err) {
    // Gracefully continue to Product Hub API
  }

  // 2. Query Live Product Hub Cart Item API (/public-api/v1/products/{id})
  if (!product && productId) {
    try {
      const liveItem = await fetchProductCartItem(productId);
      if (liveItem && (liveItem.price || liveItem.monthlyPrice || liveItem.productName || liveItem.name)) {
        product = {
          ...liveItem,
          id: liveItem.id || liveItem.productId || productId,
          productId: liveItem.productId || liveItem.id || productId,
          availableQuantity: 999,
          status: 'active',
        };
      }
    } catch (err) {
      console.warn(`[Product Hub Availability] Error checking live item "${productId}":`, err.message);
    }
  }

  // 3. Fallback: Search all live Product Hub offerings
  if (!product && productId) {
    try {
      const hubProducts = await fetchLiveProductHubTemplates();
      if (Array.isArray(hubProducts)) {
        product = hubProducts.find(
          (p) =>
            String(p.id) === String(productId) ||
            String(p.productId) === String(productId) ||
            String(p._id) === String(productId)
        );
      }
    } catch (err) {
      // ignore
    }
  }

  // 4. Fallback: Search local demo products
  if (!product && productId) {
    product = demoProducts.find(
      (p) =>
        String(p.id) === String(productId) ||
        String(p.productId) === String(productId) ||
        String(p.productCode) === String(productId)
    );
  }

  if (!product) {
    throw new AppError('Product not found', 404);
  }

  if (product.status && product.status !== 'active') {
    throw new AppError('Product is not available', 409);
  }

  if (product.availableQuantity === undefined || product.availableQuantity === null) {
    product.availableQuantity = 999;
  }

  return product;
};

// In-memory cache for single product specifications
const productDetailsCache = new Map();

/**
 * Fetch deep single product specifications, fixed fields, features, and tables from Product Info Hub API.
 * Endpoint: https://dpdlab1.slt.lk:703/public-api/v1/integration/products/{productId}
 */
export const fetchProductDetailsFromHub = async (productId) => {
  if (!productId) return null;

  // Check cache (TTL 10 mins)
  const cached = productDetailsCache.get(productId);
  if (cached && Date.now() - cached.timestamp < 10 * 60 * 1000) {
    return cached.data;
  }

  dotenv.config({ override: true });
  const baseUrl = process.env.PRODUCT_HUB_DETAILS_URL || 'https://dpdlab1.slt.lk:703/public-api/v1/integration/products';
  const detailUrl = `${baseUrl}/${productId}`;
  console.log(`\x1b[36m[Product Hub Detail API]\x1b[0m Fetching specs for product \x1b[33m${productId}\x1b[0m from \x1b[35m${detailUrl}\x1b[0m ...`);

  try {
    const res = await fetch(detailUrl, {
      headers: {
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (res.ok) {
      const json = await res.json();
      console.log(`\x1b[32m[Product Hub Detail API] Successfully retrieved specifications for ${json.product?.productName || productId} (${json.tables?.length || 0} tables)\x1b[0m`);
      const payload = {
        success: true,
        source: 'LIVE_PRODUCT_HUB',
        product: json.product,
        tables: json.tables || [],
      };
      productDetailsCache.set(productId, { timestamp: Date.now(), data: payload });
      return payload;
    } else {
      console.warn(`\x1b[33m[Product Hub Detail API] Product specs not found or in design (Status: ${res.status})\x1b[0m`);
      return {
        success: false,
        source: 'NOTICE',
        message: 'Network Notice: Detailed specifications currently in design or unavailable from Product Info Hub.',
        data: null,
      };
    }
  } catch (err) {
    console.warn(`\x1b[31m[Product Hub Detail API] Network error: ${err.message}\x1b[0m`);
    return {
      success: false,
      source: 'NETWORK_ERROR',
      message: `Network Notice: Unable to connect to Product Info Hub (${err.message}).`,
      data: null,
    };
  }
};

/**
 * Get product details by ID (Tries Hub Detail API first, falls back with clean notice)
 */
export const getProductDetails = async (id) => {
  // 1. Live Hub Query
  const hubResult = await fetchProductDetailsFromHub(id);
  if (hubResult && hubResult.success) {
    return hubResult;
  }

  return {
    success: false,
    source: hubResult?.source || 'NOTICE',
    message: hubResult?.message || 'Network Notice: Detailed specifications currently in design or unavailable from Product Info Hub.',
    data: null,
  };
};

/**
 * Fetches Left Sidebar Product Tree (Hierarchy) from Product Hub (/public-api/v1/products/hierarchy)
 */
export const fetchProductHierarchy = async () => {
  dotenv.config({ override: true });
  const hierarchyUrl = process.env.PRODUCT_HUB_HIERARCHY_URL || 'https://dpdlab1.slt.lk:703/public-api/v1/products/hierarchy';

  const token = await getProductHubToken();
  try {
    console.log(`\x1b[36m[Product Hub Hierarchy]\x1b[0m Fetching hierarchy from: \x1b[33m${hierarchyUrl}\x1b[0m`);
    const res = await fetch(hierarchyUrl, {
      headers: {
        Authorization: token ? `Bearer ${token}` : '',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      console.warn(`\x1b[31m[Product Hub Hierarchy] Failed with status ${res.status}\x1b[0m`);
      return [];
    }

    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : raw.items || raw.data || [];

    // Filter out dummy/test nodes
    const cleanNodes = (nodes) => {
      if (!Array.isArray(nodes)) return [];
      return nodes
        .filter((n) => {
          const name = (n.name || n.productName || '').toLowerCase();
          return !name.includes('test');
        })
        .map((n) => ({
          id: n.id,
          name: n.name || n.productName || 'Category',
          children: cleanNodes(n.children),
        }));
    };

    const cleaned = cleanNodes(list);
    return cleaned;
  } catch (err) {
    console.warn('[Product Hub Hierarchy] Error:', err.message);
    return [];
  }
};

/**
 * Fetches Product Cart metadata by ID from Product Hub (/public-api/v1/products/{id})
 */
export const fetchProductCartItem = async (id) => {
  dotenv.config({ override: true });
  const baseUrl = process.env.PRODUCT_HUB_CART_URL || 'https://dpdlab1.slt.lk:703/public-api/v1/products';
  const cartUrl = `${baseUrl}/${id}`;

  const token = await getProductHubToken();
  try {
    console.log(`\x1b[36m[Product Hub Cart Item]\x1b[0m Fetching cart item from: \x1b[33m${cartUrl}\x1b[0m`);
    const res = await fetch(cartUrl, {
      headers: {
        Authorization: token ? `Bearer ${token}` : '',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      console.warn(`\x1b[31m[Product Hub Cart Item] Failed with status ${res.status}\x1b[0m`);
      return null;
    }

    const data = await res.json();
    const fv = data.fieldValues || {};
    const dataObj = data.data || {};
    const attr = data.attributes || {};

    const rawInstFee =
      data['Installation Charge'] ??
      data['Installation Fee'] ??
      data.installationFee ??
      data.installation_fee ??
      dataObj['Installation Charge'] ??
      dataObj['Installation Fee'] ??
      dataObj.installationFee ??
      fv['Installation Charge'] ??
      fv['Installation Fee'] ??
      attr['Installation Charge'] ??
      attr['Installation Fee'];

    const installationFee =
      rawInstFee !== undefined && rawInstFee !== null && String(rawInstFee).trim() !== ''
        ? Number(rawInstFee) || 0
        : 0;

    return {
      id: data.id || id,
      productId: data.id || id,
      productName: data.productName || data.name || 'SLT Package',
      name: data.productName || data.name || 'SLT Package',
      price: Number(data.price || data.monthlyPrice || 0),
      monthlyPrice: Number(data.price || data.monthlyPrice || 0),
      installationFee,
      description: data.description || '',
      source: 'LIVE_PRODUCT_HUB',
    };
  } catch (err) {
    console.warn('[Product Hub Cart Item] Error:', err.message);
    return null;
  }
};
