import { useState } from 'react';
import { Flag } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type MessageReportButtonProps = {
  messageId: string;
  source: 'marketplace' | 'delivery';
};

const MESSAGE_REPORT_CATEGORIES = [
  ['abusive_content', 'Abusive or inappropriate content'],
  ['harassment', 'Harassment'],
  ['spam', 'Spam'],
] as const;

export function MessageReportButton({ messageId, source }: MessageReportButtonProps) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<(typeof MESSAGE_REPORT_CATEGORIES)[number][0]>('abusive_content');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [reported, setReported] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitReport(event: React.FormEvent) {
    event.preventDefault();
    const reason = description.trim();
    if (reason.length < 3 || submitting) return;

    setSubmitting(true);
    setError(null);
    const { error: reportError } = await supabase.rpc('submit_message_report', {
      p_message_id: messageId,
      p_message_source: source,
      p_violation_category: category,
      p_description: reason,
    });
    if (reportError) {
      setError(reportError.message);
    } else {
      setReported(true);
      setOpen(false);
      setDescription('');
    }
    setSubmitting(false);
  }

  if (reported) {
    return <span className="text-[10px] text-sage-700">Reported to moderation</span>;
  }

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => {
          setOpen((current) => !current);
          setError(null);
        }}
        className="inline-flex items-center gap-1 text-[10px] text-ink-500 underline hover:text-terracotta-700"
      >
        <Flag className="h-3 w-3" aria-hidden="true" />
        Report message
      </button>
      {open && (
        <form onSubmit={(event) => void submitReport(event)} className="mt-2 space-y-2 rounded-lg border border-ink-200 bg-white p-2 text-left">
          <label className="block text-[10px] font-medium text-ink-700">
            Reason
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value as typeof category)}
              className="input-field mt-1 w-full text-xs"
            >
              {MESSAGE_REPORT_CATEGORIES.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label className="block text-[10px] font-medium text-ink-700">
            What should moderators review?
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value.slice(0, 1000))}
              minLength={3}
              maxLength={1000}
              required
              className="input-field mt-1 min-h-16 w-full resize-y text-xs"
            />
          </label>
          {error && <p role="alert" className="text-[10px] text-terracotta-700">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary px-2 py-1 text-[10px]">
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || description.trim().length < 3}
              className="btn-primary px-2 py-1 text-[10px]"
            >
              {submitting ? 'Submitting…' : 'Submit report'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
