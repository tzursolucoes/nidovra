import { Buffer } from 'node:buffer';

type PdfTextLine = [x: number, y: number, text: string];

/** Extrato sintético cuja saída continua na página seguinte. */
export function nubankPdfFixture(edit: (text: string, page: number) => string = (text) => text): Uint8Array {
  const header: PdfTextLine[] = [
    [361, 768, 'CPF'], [442, 768, 'Agência'], [484, 768, '0001'], [509, 768, 'Conta'],
    [487, 756, '12345678-9'],
    [57, 705, '01 DE FEVEREIRO DE 2024'], [179, 705, 'a'], [186, 705, '29 DE FEVEREIRO DE 2024'],
    [469, 705, 'Valores em R$'],
  ];
  const contents: PdfTextLine[][] = [
    [
      [337, 670, 'Saldo inicial'], [514, 670, '100,00'],
      [337, 650, 'Rendimento líquido'], [510, 650, '+0,00'],
      [337, 630, 'Total de entradas'], [495, 630, '+77,53'],
      [337, 610, 'Total de saídas'], [496, 610, '-17,29'],
      [337, 590, 'Saldo final do período'], [519, 590, '160,24'],
      [57, 561, 'Movimentações'],
      [58, 539, '01 FEV 2024'], [120, 539, 'Total de entradas'], [502, 539, '+ 77,53'],
      [120, 518, 'Transferência Recebida'], [262, 518, 'Origem sintética'], [510, 518, '77,53'],
      [58, 217, '29 FEV 2024'], [120, 217, 'Total de saídas'], [506, 217, '- 17,29'],
    ],
    [
      [120, 674, 'Compra no débito'], [262, 674, 'Loja sintética'], [507, 674, '17,29'],
      [57, 494, 'O saldo líquido corresponde ao total de depósitos.'],
    ],
  ];
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R 7 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  for (const [index, body] of contents.entries()) {
    const footer: PdfTextLine[] = [
      [57, 116, 'Tem alguma dúvida?'],
      [109, 60, 'Extrato gerado dia 01 de março de 2024 às 12:00'],
      [515, 60, (index + 1) + ' de 2'],
    ];
    const stream = [...header, ...body, ...footer].map(([x, y, value]) => (
      'BT /F1 8 Tf 1 0 0 1 ' + x + ' ' + y + ' Tm (' + edit(value, index + 1) + ') Tj ET'
    )).join('\n');
    const streamId = objects.length + 1;
    objects.push('<< /Length ' + Buffer.byteLength(stream, 'latin1') + ' >>\nstream\n' + stream + '\nendstream');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + streamId + ' 0 R >>');
  }
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  pdf += offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Uint8Array.from(Buffer.from(pdf, 'latin1'));
}
