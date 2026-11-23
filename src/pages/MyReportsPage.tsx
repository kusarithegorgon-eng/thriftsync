import { useEffect, useState } from 'react';
import { FileText, MessageSquareWarning, ShieldAlert } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { supabase, type GeneralReport } from '@/lib/supabase';
import { useRouter } from '@/lib/router';

const STATUS_LABELS: Record<GeneralReport['status'], string> = {
  pending_review: 'Pending Review',
  under_review: 'Under Review',
  action_taken: 'Action Taken',
  no_violation: 'No Violation Found',
  escalated: 'Escalated to Administrator',
};

const CATEGORY_LABELS: Record<GeneralReport['violation_category'], string> = {
  counterfeit_item: 'Counterfeit or fake item',
  stolen_goods: 'Stolen or prohibited goods',
  misleading_location: 'Misleading location',
  abusive_content: 'Abusive or inappropriate content',
  harassment: 'Harassment',
  spam: 'Spam',
};

type MyReport = Pick<GeneralReport,
  'id' | 'violation_category' | 'description' | 'status' | 'moderation_priority' |
  'reported_listing_title' | 'reported_message_source' | 'reported_message_snapshot' | 'created_at'
>;

export function MyReportsPage() {
  const { user } = useAuth();
  const { navigate } = useRouter();
  const [reports, setReports] = useState<MyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadReports() {
      if (!user) {
        setReports([]);
        setError(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setReports([]);
      setError(null);
      const { data, error: loadError } = await supabase
        .from('general_reports')
        .select('id, violation_category, description, status, moderation_priority, reported_listing_title, reported_message_source, reported_message_snapshot, created_at')
        .eq('reporter_id', user.id)
        .order('created_at', { ascending: false })
        .limit(50);
      if (!active) return;
      if (loadError) {
        setError(`Could not load your reports: ${loadError.message}`);
      } else {
        setReports((data as MyReport[]) || []);
        setError(null);
      }
      setLoading(false);
    }

    void loadReports();
    return () => { active = false; };
  }, [user]);

  if (!user) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20 text-center">
        <p className="mb-4 text-sm text-ink-500">Sign in to view your reports.</p>
        <button type="button" onClick={() => navigate({ name: 'auth' })} className="btn-primary">
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-terracotta-100">
          <ShieldAlert className="h-5 w-5 text-terracotta-700" />
        </div>
        <div>
          <h1 className="font-serif text-2xl font-bold text-ink-900">My Reports</h1>
          <p className="text-sm text-ink-500">Review moderation updates for reports you submitted.</p>
        </div>
      </div>

      {error && <p role="alert" className="mb-4 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{error}</p>}
      {loading ? (
        <p className="py-12 text-center text-sm text-ink-500">Loading reports…</p>
      ) : reports.length === 0 ? (
        <div className="card p-8 text-center">
          <FileText className="mx-auto mb-3 h-8 w-8 text-ink-300" />
          <p className="text-sm text-ink-500">You haven’t submitted any content reports.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((report) => (
            <article key={report.id} className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="badge bg-ink-100 text-ink-700">{CATEGORY_LABELS[report.violation_category]}</span>
                <span className={`badge ${
                  ['pending_review', 'under_review', 'escalated'].includes(report.status)
                    ? 'bg-amber-100 text-amber-800'
                    : report.status === 'action_taken'
                      ? 'bg-sage-100 text-sage-800'
                      : 'bg-ink-100 text-ink-600'
                }`}>
                  {STATUS_LABELS[report.status]}
                </span>
              </div>
              {report.reported_listing_title && (
                <p className="mt-3 text-sm font-medium text-ink-800">
                  Reported listing: {report.reported_listing_title}
                </p>
              )}
              {report.reported_message_snapshot && (
                <blockquote className="mt-3 border-l-2 border-terracotta-300 pl-3 text-sm text-ink-600">
                  <span className="mb-1 flex items-center gap-1 text-[10px] font-medium uppercase text-ink-400">
                    <MessageSquareWarning className="h-3 w-3" />
                    Reported {report.reported_message_source === 'delivery' ? 'delivery' : 'marketplace'} message
                  </span>
                  {report.reported_message_snapshot}
                </blockquote>
              )}
              <p className="mt-3 whitespace-pre-wrap text-sm text-ink-600">{report.description}</p>
              <p className="mt-3 text-xs text-ink-400">
                Priority: {report.moderation_priority} · Submitted {new Date(report.created_at).toLocaleString()}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
