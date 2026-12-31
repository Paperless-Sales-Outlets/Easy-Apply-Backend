/**
 * Global error handling middleware
 * Catches and formats all errors in a consistent manner
 */


/**
 * Custom error class for operational errors
 */
export class AppError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Error handler middleware
 */
export const errorHandler = (err, req, res, _next) => {
  let error = { ...err };
  error.message = err.message;

  // Log error for debugging
  console.error('Error:', err);

  // Mongoose bad ObjectId
  if (err.name === 'CastError') {
    const message = 'Resource not found';
    error = new AppError(message, 404);
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    const field = err.keyValue ? Object.keys(err.keyValue)[0] : '';
    const displayField = field === 'NIC' ? 'NIC / Passport / BR Number' : field;
    const message = displayField
      ? `${displayField.charAt(0).toUpperCase() + displayField.slice(1)} is already registered`
      : 'Duplicate field value entered';
    error = new AppError(message, 400);
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const message = Object.values(err.errors).map((val) => val.message).join(', ');
    error = new AppError(message, 400);
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    const message = 'Invalid token';
    error = new AppError(message, 401);
  }

  if (err.name === 'TokenExpiredError') {
    const message = 'Token expired';
    error = new AppError(message, 401);
  }

  // Upload limits (multer) are a client mistake, not a server fault.
  if (err.name === 'MulterError') {
    const tooLarge = err.code === 'LIMIT_FILE_SIZE';
    error = new AppError(tooLarge ? 'File too large' : err.message, tooLarge ? 413 : 400);
  }

  // PostgreSQL error codes
  if (err.code === '22P02') {
    error = new AppError('Invalid resource identifier format', 400);
  } else if (err.code === '23505') {
    error = new AppError('A record with these details already exists', 409);
  } else if (err.code === '23503') {
    error = new AppError('Referenced record does not exist', 400);
  }

  // Default to err.status / error.statusCode or res.statusCode or 500 server error
  const statusCode = err.status || error.statusCode || (res.statusCode && res.statusCode !== 200 ? res.statusCode : 500);
  const rawMessage = error.message || 'Internal server error';
  const message =
    statusCode >= 500 && process.env.NODE_ENV === 'production' && !error.isOperational
      ? 'Internal server error'
      : rawMessage;

  // Don't leak stack trace in production
  const responseData = {
    success: false,
    message,
    ...(err.code ? { code: err.code } : {}),
    ...(err.lockoutRemaining !== undefined ? { lockoutRemaining: err.lockoutRemaining } : {}),
    ...(err.lockedUntil ? { lockedUntil: err.lockedUntil } : {}),
    ...(err.cooldownRemaining !== undefined ? { cooldownRemaining: err.cooldownRemaining } : {}),
    ...(err.resendAvailableAt ? { resendAvailableAt: err.resendAvailableAt } : {}),
    ...(err.attemptsRemaining !== undefined ? { attemptsRemaining: err.attemptsRemaining } : {}),
    ...(err.otpRemaining !== undefined ? { otpRemaining: err.otpRemaining } : {}),
    ...(err.expiresAt ? { expiresAt: err.expiresAt } : {}),
  };

  if (process.env.NODE_ENV === 'development') {
    responseData.stack = err.stack;
  }

  return res.status(statusCode).json(responseData);
};

/**
 * 404 Not Found handler
 */
export const notFound = (req, res, next) => {
  const error = new AppError(`Route not found: ${req.originalUrl}`, 404);
  next(error);
};
