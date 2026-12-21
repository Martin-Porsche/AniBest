export const PROFILE_BIO_LIMIT = 160;

const JPEG_URL = "data:image/jpeg;base64,";
const MAX_AVATAR_BYTES = 49_152;
const MAX_AVATAR_URL_LENGTH = 65_559;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_SIDE = 8_192;
const MAX_INPUT_PIXELS = 32_000_000;
const AVATAR_SIDE = 256;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const BIO_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Cs}]/u;

export function normalizePrivateBio(value) {
  if (typeof value !== "string") throw new TypeError("Invalid profile bio.");
  const text = value.replace(/\r\n/g, "\n");
  if (BIO_CONTROLS.test(text)) throw new TypeError("Invalid characters in profile bio.");
  const bio = text.trim();
  if (bio.length > 2 * PROFILE_BIO_LIMIT || [...bio].length > PROFILE_BIO_LIMIT) {
    throw new RangeError("Profile bio is too long.");
  }
  return bio;
}

const tag = (bytes, at, name) => [...name].every((letter, i) => bytes[at + i] === letter.charCodeAt(0));
const be16 = (bytes, at) => bytes[at] * 256 + bytes[at + 1];
const le24 = (bytes, at) => bytes[at] + bytes[at + 1] * 256 + bytes[at + 2] * 65_536;

function jpegDimensions(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  let index = 2;
  while (index < bytes.length) {
    if (bytes[index++] !== 0xff) return null;
    while (bytes[index] === 0xff) index++;
    const marker = bytes[index++];
    if (marker === 0xd9 || marker === 0xda || index + 2 > bytes.length) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = be16(bytes, index);
    if (length < 2 || index + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8) return null;
      return { mime: "image/jpeg", width: be16(bytes, index + 5), height: be16(bytes, index + 3) };
    }
    index += length;
  }
  return null;
}

function sourceDimensions(bytes) {
  if (bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (PNG_MAGIC.every((byte, i) => bytes[i] === byte)) {
    if (bytes.length < 33 || view.getUint32(8) !== 13 || !tag(bytes, 12, "IHDR")) return null;
    return { mime: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (tag(bytes, 0, "RIFF") && tag(bytes, 8, "WEBP")) {
    if (view.getUint32(4, true) + 8 !== bytes.length) return null;
    const size = view.getUint32(16, true);
    if (20 + size > bytes.length) return null;
    const mime = "image/webp";
    if (tag(bytes, 12, "VP8X") && size === 10) {
      return { mime, width: 1 + le24(bytes, 24), height: 1 + le24(bytes, 27) };
    }
    if (tag(bytes, 12, "VP8L") && size >= 5 && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      return { mime, width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
    }
    if (tag(bytes, 12, "VP8 ") && size >= 10 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { mime, width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    return null;
  }
  return jpegDimensions(bytes);
}

function safeDimensions(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) &&
    width >= 1 && height >= 1 && width <= MAX_INPUT_SIDE && height <= MAX_INPUT_SIDE &&
    width * height <= MAX_INPUT_PIXELS;
}

export function normalizePrivateAvatar(value) {
  if (value == null) return null;
  if (typeof value !== "string" || value.length > MAX_AVATAR_URL_LENGTH || !value.startsWith(JPEG_URL + "/9j/")) {
    throw new TypeError("Invalid profile picture.");
  }
  const payload = value.slice(JPEG_URL.length);
  if (payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new TypeError("Invalid JPEG data.");
  let latin;
  try { latin = atob(payload); } catch { throw new TypeError("Invalid JPEG data."); }
  if (btoa(latin) !== payload || latin.length > MAX_AVATAR_BYTES ||
      latin.charCodeAt(latin.length - 2) !== 0xff || latin.charCodeAt(latin.length - 1) !== 0xd9) {
    throw new TypeError("Invalid JPEG data.");
  }
  const info = jpegDimensions(Uint8Array.from(latin, char => char.charCodeAt(0)));
  if (!info || info.width !== info.height || info.width < 1 || info.width > AVATAR_SIDE) {
    throw new TypeError("Invalid profile picture dimensions.");
  }
  return value;
}

async function decodeAvatar(blob) {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    const loaded = new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new TypeError("Could not decode profile picture."));
    });
    image.src = objectUrl;
    await loaded;
    return { image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(objectUrl) };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function avatarJpeg(decoded) {
  const { image, width, height } = decoded;
  const crop = Math.min(width, height);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Could not prepare profile picture.");
  for (const side of [AVATAR_SIDE, 224, 192, 160, 128, 96]) {
    canvas.width = side;
    canvas.height = side;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, side, side);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, side, side);
    for (const quality of [0.86, 0.72, 0.6, 0.48]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob || blob.type !== "image/jpeg" || blob.size === 0 || blob.size > MAX_AVATAR_BYTES) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let latin = "";
      for (const byte of bytes) latin += String.fromCharCode(byte);
      return normalizePrivateAvatar(JPEG_URL + btoa(latin));
    }
  }
  throw new RangeError("Profile picture could not fit the upload limit.");
}

export async function prepareProfileAvatar(file) {
  if (!(file instanceof Blob) || file.size < 1 || file.size > MAX_INPUT_BYTES) {
    throw new TypeError("Invalid or oversized profile picture.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const info = sourceDimensions(bytes);
  if (!info || !safeDimensions(info.width, info.height)) throw new TypeError("Unsupported profile picture.");
  const decoded = await decodeAvatar(new Blob([bytes], { type: info.mime }));
  try {
    if (!safeDimensions(decoded.width, decoded.height)) throw new RangeError("Profile picture dimensions are too large.");
    return await avatarJpeg(decoded);
  } finally {
    decoded.close();
  }
}
