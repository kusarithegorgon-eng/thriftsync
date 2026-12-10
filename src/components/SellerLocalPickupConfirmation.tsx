import { useState } from 'react';
import { Camera, CheckCircle2 } from 'lucide-react';
import { HandoffQrScanner } from '@/components/HandoffQrScanner';
import { supabase } from '@/lib/supabase';
import { formatPrice } from '@/lib/utils';

export function SellerLocalPickupConfirmation({
  orderId,
  paymentMethod,
  amount,
  onConfirmed,
}: {
  orderId: string;
  paymentMethod: 'stripe' | 'paymongo' | 'voucher' | 'gcash_demo' | 'cash_on_delivery' | 'unknown';
  amount: number;
  onConfirmed: () => void;
}) {
  const [code, setCode] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cashCollected, setCashCollected] = useState(false);

  function handleScan(value: string) {
    const scannedCode = value.trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(scannedCode)) {
      setError('This QR code is not a valid local pickup handoff code.');
      setScannerOpen(false);
      return;
    }
    setCode(scannedCode);
    setError(null);
    setScannerOpen(false);
  }

  async function confirmHandoff(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    const { data, error: confirmError } = await supabase.rpc('confirm_seller_local_pickup_handoff', {
      p_order_id: orderId,
      p_handoff_code: code,
      p_cash_collected: cashCollected,
    });
    if (confirmError) {
      setError(`Could not confirm local pickup: ${confirmError.message}`);
      setLoading(false);
      return;
    }
    const result = (data as { success: boolean; message: string }[] | null)?.[0];
    if (!result?.success) {
      setError(result?.message || 'The local pickup handoff was not confirmed.');
      setLoading(false);
      return;
    }
    setCode('');
    onConfirmed();
    setLoading(false);
  }

  return (
    <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3">
      <p className="text-xs font-medium text-sky-900">Confirm in-person pickup</p>
      <p className="mt-1 text-[10px] text-sky-800">Scan the buyer’s one-time QR code, or enter its code, to record the agreed handoff.</p>
      {paymentMethod === 'cash_on_delivery' && (
        <label className="mt-2 flex items-start gap-2 text-xs text-sky-900">
          <input
            type="checkbox"
            checked={cashCollected}
            onChange={(event) => setCashCollected(event.target.checked)}
            className="mt-0.5"
          />
          <span>Confirm you collected {formatPrice(amount)} in cash from the buyer.</span>
        </label>
      )}
      <form onSubmit={(event) => void confirmHandoff(event)} className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 12))}
          placeholder="12-character buyer handoff code"
          aria-label="Buyer local pickup handoff code"
          pattern="[A-F0-9]{12}"
          maxLength={12}
          required
          className="input-field min-w-0 flex-1 font-mono text-xs uppercase"
        />
        <button type="button" onClick={() => setScannerOpen(true)} className="btn-secondary inline-flex items-center justify-center gap-2 text-xs">
          <Camera className="h-4 w-4" /> Scan buyer QR
        </button>
        <button type="submit" disabled={loading || code.length !== 12 || (paymentMethod === 'cash_on_delivery' && !cashCollected)} className="btn-primary inline-flex items-center justify-center gap-2 text-xs">
          <CheckCircle2 className="h-4 w-4" /> {loading ? 'Confirming…' : 'Confirm handoff'}
        </button>
      </form>
      {error && <p role="alert" className="mt-2 text-xs text-terracotta-700">{error}</p>}
      {scannerOpen && <HandoffQrScanner onScan={handleScan} onClose={() => setScannerOpen(false)} />}
    </div>
  );
}
