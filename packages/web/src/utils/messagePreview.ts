interface Previewed {
  text: string;
  images?: readonly unknown[];
  /** How many images could not be copied. */
  missingImages?: number;
}

/** A message in one line, also when it has no words. */
export function messagePreview({
  text,
  images = [],
  missingImages = 0,
}: Previewed): string {
  const pictures = images.length + missingImages;
  if (text || pictures === 0) return text;
  return pictures === 1 ? "Picture" : `${pictures} pictures`;
}
