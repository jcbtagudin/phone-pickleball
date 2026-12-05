// The QR code the monitor shows for the phone, as an SVG (the qrcode package's core and SVG renderer,
// which need nothing from Node).
import QRCode from 'qrcode/lib/core/qrcode.js';
import SvgTag from 'qrcode/lib/renderer/svg-tag.js';

export function qrSvg(text) {
  const opts = { margin: 1, color: { dark: '#0b1d2a', light: '#ffffff' } };
  return SvgTag.render(QRCode.create(text, { errorCorrectionLevel: 'M' }), opts);
}
