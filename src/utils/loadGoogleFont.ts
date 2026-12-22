export async function loadGoogleFont(
  family: string,
  weight: number,
  text: string
): Promise<ArrayBuffer> {
  const params = new URLSearchParams({
    family: `${family}:wght@${weight}`,
    text,
  });
  const css = await fetch(
    `https://fonts.googleapis.com/css2?${params.toString()}`
  ).then(res => res.text());

  const fontUrl = css.match(
    /src: url\((.+?)\) format\('(opentype|truetype)'\)/
  )?.[1];
  if (fontUrl === undefined) {
    throw new Error(`Cannot find the font file for ${family} ${weight}.`);
  }

  return fetch(fontUrl).then(res => res.arrayBuffer());
}
