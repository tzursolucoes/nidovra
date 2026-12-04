import { Buffer } from 'node:buffer';

/** PDF sintético com as mesmas datas e valores da fixture OFX, sem dados do extrato original. */
export function interPdfFixture(edit: (content: string) => string = (content) => content, pageCount = 1): Uint8Array {
  const lines = [
    [40, 748, 'Banco Inter, Agência: 9999-0, Conta: 123456789-0'],
    [40, 731, 'Período: 01/02/2024 a 29/02/2024'],
    [40, 704, 'Saldo total'],
    [121, 704, 'Saldo disponível:'],
    [201, 704, 'Saldo bloqueado:'],
    [40, 691, 'R$ 160,24'],
    [121, 691, 'R$ 160,24'],
    [201, 691, 'R$ 0,00'],
    [40, 641, '1 de Fevereiro de 2024 Saldo do dia: R$ 177,53'],
    [434, 642, 'Valor'],
    [479, 642, 'Saldo por transação'],
    [44, 614, 'Crédito sintético'],
    [418, 614, 'R$ 77,53'],
    [512, 614, 'R$ 177,53'],
    [40, 571, '29 de Fevereiro de 2024 Saldo do dia: R$ 160,24'],
    [44, 544, 'Pagamento sintético'],
    [418, 544, '-R$ 17,29'],
    [512, 544, 'R$ 160,24'],
    [40, 76, 'Fale com a gente'],
  ] as const;
  const stream = edit(lines.map(([x, y, message]) => (
    'BT /F1 8 Tf 1 0 0 1 ' + x + ' ' + y + ' Tm (' + message + ') Tj ET'
  )).join('\n'));
  const pages = Array.from({ length: pageCount }, (_, index) => (index + 5) + ' 0 R').join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + pages + '] /Count ' + pageCount + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Length ' + Buffer.byteLength(stream, 'latin1') + ' >>\nstream\n' + stream + '\nendstream',
    ...Array.from({ length: pageCount }, () =>
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>'),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((obj, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + obj + '\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  pdf += offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Uint8Array.from(Buffer.from(pdf, 'latin1'));
}
