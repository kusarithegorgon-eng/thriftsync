import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';

export function HandoffCodeQr({
  code,
  label,
  recipient = 'courier',
}: {
  code: string;
  label: string;
  recipient?: 'courier' | 'seller';
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className="mt-2 text-xs font-medium text-sky-800 underline"
      >
        {open ? 'Hide QR code' : `Show QR code for ${recipient}`}
      </button>
      {open && (
        <div className="mt-3 inline-flex flex-col items-center gap-2 rounded-lg border border-sky-200 bg-white p-3">
          <QRCodeSVG value={code} size={160} level="M" />
          <span className="text-[10px] text-ink-500">{label} · show this only at handoff</span>
        </div>
      )}
    </>
  );
}
