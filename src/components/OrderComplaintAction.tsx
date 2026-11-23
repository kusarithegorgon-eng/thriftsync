import { useCallback, useState, type FormEvent } from 'react';
import { MessageSquareWarning } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

type Complaint = {
  category: string;
  status: 'pending' | 'under_review' | 'resolved' | 'dismissed';
  created_at: string;
};

const CATEGORIES = [
  { value: 'incomplete_or_not_received', label: 'Incomplete or item not received' },
  { value: 'cancelled_order', label: 'Cancelled transaction' },
  { value: 'disputed_transaction', label: 'Disputed transaction' },
  { value: 'other', label: 'Other order issue' },
];

export function OrderComplaintAction({ orderId }: { orderId: string }) {
  const { user } = useAuth();
  const [complaint, setComplaint] = useState<Complaint | null>(null);
  const [category, setCategory] = useState(CATEGORIES[0].value);
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadComplaint = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('order_transaction_complaints')
      .select('category, status, created_at')
      .eq('order_id', orderId)
      .eq('reporter_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (loadError) {
      setError(`Could not load complaint status: ${loadError.message}`);
    } else {
      setComplaint(data as Complaint | null);
      setError(null);
    }
    setLoaded(true);
    setLoading(false);
  }, [orderId, user]);

  async function submitComplaint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    const { data, error: submitError } = await supabase.rpc('submit_order_transaction_complaint', {
      p_order_id: orderId,
      p_category: category,
      p_description: description,
    });
    if (submitError) {
      setError(`Could not submit your transaction complaint: ${submitError.message}`);
      setSubmitting(false);
      return;
    }
    if (!data) {
      setError('The complaint was not saved. Please try again.');
      setSubmitting(false);
      return;
    }
    setDescription('');
    setOpen(false);
    await loadComplaint();
    setSubmitting(false);
  }

  const hasOpenComplaint = complaint?.status === 'pending' || complaint?.status === 'under_review';

  return (
    <div className="mt-3 border-t border-ink-100 pt-3">
      {complaint && (
        <p className="mb-2 text-[11px] text-ink-500">
          Latest complaint: {complaint.status.replace(/_/g, ' ')} · {complaint.category.replace(/_/g, ' ')}
        </p>
      )}
      {!hasOpenComplaint && (
        <button
          type="button"
          onClick={() => {
            const shouldOpen = !open;
            setOpen(shouldOpen);
            if (shouldOpen && !loaded) void loadComplaint();
          }}
          disabled={loading}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-terracotta-700 hover:text-terracotta-900"
        >
          <MessageSquareWarning className="h-3.5 w-3.5" />
          {open ? 'Close complaint form' : complaint ? 'Submit another complaint' : 'Report an order issue'}
        </button>
      )}
      {open && (
        <form onSubmit={(event) => void submitComplaint(event)} className="mt-3 space-y-2 rounded-lg bg-ink-50 p-3">
          <label className="block text-xs text-ink-600">
            Issue type
            <select value={category} onChange={(event) => setCategory(event.target.value)} className="input-field mt-1 text-xs">
              {CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          <label className="block text-xs text-ink-600">
            Describe what happened (10–2,000 characters)
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              minLength={10}
              maxLength={2000}
              required
              className="input-field mt-1 min-h-24 resize-y text-xs"
            />
          </label>
          <p className="text-[10px] text-ink-500">
            Your complaint details are visible to you and system administrators. The other participant is notified. This report does not automatically cancel or refund the order.
          </p>
          {error && <p role="alert" className="text-xs text-terracotta-700">{error}</p>}
          <button type="submit" disabled={submitting || description.trim().length < 10} className="btn-primary text-xs">
            {submitting ? 'Submitting…' : 'Submit complaint'}
          </button>
        </form>
      )}
      {error && !open && <p role="alert" className="mt-2 text-xs text-terracotta-700">{error}</p>}
    </div>
  );
}
