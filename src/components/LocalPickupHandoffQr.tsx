import { useEffect, useState } from 'react';
import { QrCode } from 'lucide-react';
import { HandoffCodeQr } from '@/components/HandoffCodeQr';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

export function LocalPickupHandoffQr({ orderId }: { orderId: string }) {
  const { user } = useAuth();
  const [code, setCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadCode() {
      if (!user) {
        setError('Sign in to open the local pickup QR.');
        setLoading(false);
        return;
      }
      const { data, error: codeError } = await supabase.rpc('get_buyer_local_pickup_handoff_code', {
        p_order_id: orderId,
      });
      if (!active) return;
      if (codeError || !data) {
        setError(`Could not load the handoff QR${codeError ? `: ${codeError.message}` : '.'}`);
      } else {
        setCode(data as string);
        setError(null);
      }
      setLoading(false);
    }
    void loadCode();
    return () => { active = false; };
  }, [orderId, user]);

  if (loading) return <p className="mt-2 text-xs text-ink-500">Preparing your secure pickup QR…</p>;
  if (error || !code) return <p role="alert" className="mt-2 text-xs text-terracotta-700">{error || 'Pickup QR is unavailable.'}</p>;

  return (
    <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-sky-900">
        <QrCode className="h-4 w-4" /> Show this one-time code to the seller at pickup
      </p>
      <p className="mt-1 font-mono text-lg font-bold tracking-widest text-sky-900">{code}</p>
      <HandoffCodeQr code={code} label="Local pickup confirmation code" recipient="seller" />
    </div>
  );
}
