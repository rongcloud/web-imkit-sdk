export const IMAGE_MESSAGE_MIN_EDGE = 100;
export const IMAGE_MESSAGE_MAX_EDGE = 240;

export interface IImageDisplayDimensions {
  width: number;
  height: number;
}

/** Calculate the display frame from an image asset's own dimensions. */
export const calculateImageDisplayDimensions = (
  width: number,
  height: number,
): IImageDisplayDimensions => {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
    return { width: IMAGE_MESSAGE_MIN_EDGE, height: IMAGE_MESSAGE_MIN_EDGE };
  }

  const shortEdge = Math.min(width, height);
  const longEdge = Math.max(width, height);
  const fitScale = Math.min(1, IMAGE_MESSAGE_MAX_EDGE / longEdge);
  const minimumScale = IMAGE_MESSAGE_MIN_EDGE / shortEdge;
  const scale = Math.max(fitScale, minimumScale);

  return {
    width: Math.min(IMAGE_MESSAGE_MAX_EDGE, width * scale),
    height: Math.min(IMAGE_MESSAGE_MAX_EDGE, height * scale),
  };
};
