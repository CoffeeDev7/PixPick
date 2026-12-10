// centralised photos
export const PLACEHOLDERS = {
  profile: '/profile_placeholder.png',
  generic: '/placeholder.png', //just example
  boardEmpty: '/do-nothing.png',
};

export function getImageSrc(imageData) {
  if (typeof imageData.src === 'string') return imageData.src;

  if (imageData.imageBytes && typeof imageData.imageBytes.toBase64 === 'function') {
    const contentType = imageData.contentType || 'image/gif';
    return `data:${contentType};base64,${imageData.imageBytes.toBase64()}`;
  }

  return '';
}

// simple img-with-fallback helper (optional convenience)
export function setImgFallback(el, fallback = PLACEHOLDERS.generic) {
  if (!el) return;
  el.onerror = null;
  el.src = fallback;
}