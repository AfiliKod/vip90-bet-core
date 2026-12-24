/**
 * Toast metni — çağıran ne verirse versin. Admin ekranları sık sık
 * `e.response?.data?.error` (API'nin `{ code, message }` hatası) nesnesini
 * `addToast`'a geçiyor; bir nesneyi React çocuğu olarak basmak uygulamayı
 * düşürür ("Objects are not valid as a React child").
 */
export function toastMessage(msg) {
  if (msg == null) return '';
  if (typeof msg === 'string') return msg;
  if (typeof msg === 'number' || typeof msg === 'boolean') return String(msg);
  if (typeof msg === 'object') {
    if (typeof msg.message === 'string' && msg.message) return msg.message;
    if (typeof msg.code === 'string' && msg.code) return msg.code;
  }
  try { return JSON.stringify(msg) ?? String(msg); } catch { return String(msg); }
}