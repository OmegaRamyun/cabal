# Regenerates assets/donate-qr.svg for the Lightning address in src/settings.mjs.
# Run once after changing the address:  pip install qrcode && python3 scripts/donate-qr.py
import re, qrcode
addr = re.search(r'LIGHTNING_ADDRESS = "([^"]+)"', open("src/settings.mjs").read()).group(1)
qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
qr.add_data("lightning:" + addr)
qr.make(fit=True)
m = qr.get_matrix(); n = len(m); rects = []
for y, row in enumerate(m):
    x = 0
    while x < n:
        if row[x]:
            s = x
            while x < n and row[x]: x += 1
            rects.append(f"M{s} {y}h{x-s}v1h-{x-s}z")
        else:
            x += 1
open("assets/donate-qr.svg", "w").write(
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges" role="img" '
    f'aria-label="QR code for the Lightning address {addr}"><rect width="{n}" height="{n}" fill="#fff"/>'
    f'<path fill="#000" d="{"".join(rects)}"/></svg>\n')
print("wrote assets/donate-qr.svg for", addr)
