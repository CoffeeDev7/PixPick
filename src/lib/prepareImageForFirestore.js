import { Bytes } from "firebase/firestore";

const MAX_FIRESTORE_IMAGE_DATA_URL_CHARS = 850 * 1024;
const MAX_FIRESTORE_IMAGE_BLOB_BYTES = Math.floor((MAX_FIRESTORE_IMAGE_DATA_URL_CHARS - 128) * 3 / 4);
const MAX_FIRESTORE_GIF_BYTES = 950 * 1024;
const MAX_COMPRESSED_IMAGE_DIMENSION = 1920;

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error || new Error("Could not read image"));
  reader.readAsDataURL(blob);
});

const canvasToBlob = (canvas, quality) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error("Could not compress image"));
  }, "image/webp", quality);
});

export async function prepareImageForFirestore(source) {
  if (typeof source === "string" && !source.startsWith("data:image/")) {
    return { src: source, size: null };
  }

  const imageBlob = typeof source === "string"
    ? await fetch(source).then((response) => response.blob())
    : source;
  const isGif = imageBlob.type.toLowerCase() === "image/gif"
    || (typeof imageBlob.name === "string" && imageBlob.name.toLowerCase().endsWith(".gif"));

  if (isGif) {
    if (imageBlob.size > MAX_FIRESTORE_GIF_BYTES) {
      throw new Error("GIF_TOO_LARGE");
    }

    return {
      imageBytes: Bytes.fromUint8Array(new Uint8Array(await imageBlob.arrayBuffer())),
      contentType: "image/gif",
      size: imageBlob.size,
    };
  }

  if (imageBlob.size <= MAX_FIRESTORE_IMAGE_BLOB_BYTES) {
    const originalDataUrl = await blobToDataUrl(imageBlob);
    if (originalDataUrl.length <= MAX_FIRESTORE_IMAGE_DATA_URL_CHARS) {
      return { src: originalDataUrl, size: imageBlob.size };
    }
  }

  const objectUrl = URL.createObjectURL(imageBlob);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not decode image"));
      element.src = objectUrl;
    });

    const baseScale = Math.min(
      1,
      MAX_COMPRESSED_IMAGE_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight)
    );
    const scales = [baseScale, baseScale * 0.8, baseScale * 0.64];
    const qualities = [0.86, 0.76, 0.66];
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare image canvas");

    for (const scale of scales) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      for (const quality of qualities) {
        const compressedBlob = await canvasToBlob(canvas, quality);
        const dataUrl = await blobToDataUrl(compressedBlob);
        if (dataUrl.length <= MAX_FIRESTORE_IMAGE_DATA_URL_CHARS) {
          return { src: dataUrl, size: compressedBlob.size };
        }
      }
    }

    throw new Error("IMAGE_TOO_LARGE");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
