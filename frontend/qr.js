import createQR from 'qrcode-generator';

// Generate the enrollment QR locally. Never put the otpauth URI in a URL or request.
export function drawQR(canvas, value) {
  const code = createQR(0,'M');
  code.addData(value,'Byte');
  code.make();
  const count = code.getModuleCount();
  const pixels = 6, border = 4;
  canvas.width = canvas.height = pixels * (count + 2 * border);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = '#10271f';
  for (let i=0; i<count; i++) for (let j=0; j<count; j++) {
    if (code.isDark(i,j)) ctx.fillRect((j + border) * pixels,(i + border) * pixels,pixels,pixels);
  }
}
