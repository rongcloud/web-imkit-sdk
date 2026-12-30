import { ImageType } from '@rongcloud/imlib-next';
import type { ImageInfo, ImageV2MessageContent } from '@rongcloud/imlib-next';

export const IMAGE_V2_THUMBNAIL_ORDER = [ImageType.SMALL, ImageType.MEDIUM, ImageType.LARGE] as const;

export const getImageV2Resources = (content?: ImageV2MessageContent): ImageInfo[] => {
  const images = content?.images;
  return Array.isArray(images) ? images : [];
};

export const getImageV2Resource = (content: ImageV2MessageContent | undefined, type: ImageType): ImageInfo | undefined => (
  getImageV2Resources(content).find((image) => image?.type === type)
);

export const getImageV2ResourceUrl = (image?: ImageInfo): string => (
  typeof image?.remoteUrl === 'string' ? image.remoteUrl.trim() : ''
);

export const getImageV2Dimensions = (content?: ImageV2MessageContent): Pick<ImageInfo, 'width' | 'height'> => {
  let smallest: ImageInfo | undefined;
  for (const image of getImageV2Resources(content)) {
    if (!image || !Number.isFinite(image.width) || !Number.isFinite(image.height) || image.width <= 0 || image.height <= 0) continue;
    if (!smallest || image.width * image.height < smallest.width * smallest.height) smallest = image;
  }
  return smallest || { width: 240, height: 240 };
};
