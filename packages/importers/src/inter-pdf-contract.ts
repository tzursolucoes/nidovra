export const maximumInterPdfBytes = 1024 * 1024;
export const maximumInterPdfTextItems = 3_000;
export const maximumInterPdfCharacters = 32_000;
export const maximumBankPdfPages = 10;

export type InterPdfTextSpan = { text: string; x: number; y: number; width: number };
export type InterPdfText = InterPdfTextSpan[];
export type PdfTextPages = InterPdfText[];
