import { createError } from '../middleware/error.js';
import { isDuplicatePhoneError, phoneExistsError } from './userPhone.js';

/** Both global and tenant compound E11000 keyPatterns carry the identity field. */
export function registrationIdentityError(error) {
  if (isDuplicatePhoneError(error)) return phoneExistsError();
  if (error?.code === 11000 && (error.keyPattern?.username || error.keyPattern?.email)) {
    return createError(409, 'USER_EXISTS', 'Kullanıcı adı veya email zaten kullanımda');
  }
  return error;
}
