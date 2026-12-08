import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Camera, CheckCircle2, Clock, KeyRound, MapPin, MessageCircle, Package, Truck } from 'lucide-react';
import { DeliveryChat } from '@/components/DeliveryChat';
import { DeliveryProofImage } from '@/components/DeliveryProofImage';
import { HandoffQrScanner } from '@/components/HandoffQrScanner';
import { CourierLicenseVerificationPanel } from '@/components/CourierLicenseVerificationPanel';
import { useAuth } from '@/lib/auth';
import { useRouter } from '@/lib/router';
import { supabase, type DeliveryJob, type DeliveryJobEvent } from '@/lib/supabase';
import { formatPrice, formatTimeAgo, cn, resizeImage } from '@/lib/utils';

type CourierOrder = {
  id: string;
  amount: number;
  payment_method: string;
  shipping_address: string | null;
  status: string;
  listings: { title: string }[] | null;
  boutiques: { name: string }[] | null;
};
type CourierJob = Pick<DeliveryJob, 'id' | 'order_id' | 'status' | 'tracking_code' | 'created_at' | 'delivery_proof_path'> & {
  order: CourierOrder;
  events: Pick<DeliveryJobEvent, 'id' | 'event_type' | 'note' | 'created_at'>[];
};
type ActionResult = { success: boolean; message: string };
type RpcResponse = { data: unknown; error: { message: string } | null };
type HandoffScanTarget = { jobId: string; kind: 'pickup' | 'delivery' };
type DeliveryTab = 'active' | 'completed';
type MobileCardTab = 'actions' | 'chat';

const demoLicenseBypassEnabled = import.meta.env.DEV
  || import.meta.env.VITE_ENABLE_DEMO_BYPASS === 'true';

const EVENT_LABELS: Record<DeliveryJobEvent['event_type'], string> = {
  assigned: 'Courier assigned',
  reassigned: 'Courier assignment changed',
  accepted: 'Delivery accepted',
  picked_up: 'Parcel picked up',
  in_transit: 'Delivery started',
  pickup_code_failed: 'Pickup code check failed',
  delivery_code_failed: 'Delivery code check failed',
  delivered: 'Delivery confirmed',
};

const STATUS_LABELS: Record<DeliveryJob['status'], string> = {
  assigned: 'Awaiting your acceptance',
  accepted: 'Accepted — collect the parcel',
  picked_up: 'Parcel picked up',
  in_transit: 'On the way to the buyer',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export function CourierDeliveriesPage() {
  const { user, profile, loading: authLoading } = useAuth();
  const { navigate } = useRouter();
  const [jobs, setJobs] = useState<CourierJob[]>([]);
  const [deliveryTab, setDeliveryTab] = useState<DeliveryTab>('active');
  const [mobileCardTabs, setMobileCardTabs] = useState<Record<string, MobileCardTab>>({});
  const [loading, setLoading] = useState(true);
  const [licenseStatusLoaded, setLicenseStatusLoaded] = useState(false);
  const [licenseVerified, setLicenseVerified] = useState(false);
  const [licenseRefreshToken, setLicenseRefreshToken] = useState(0);
  const [demoBypassSubmitting, setDemoBypassSubmitting] = useState(false);
  const [demoBypassError, setDemoBypassError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [pickupCodes, setPickupCodes] = useState<Record<string, string>>({});
  const [deliveryCodes, setDeliveryCodes] = useState<Record<string, string>>({});
  const [handoffScanTarget, setHandoffScanTarget] = useState<HandoffScanTarget | null>(null);
  const [deliveryProofs, setDeliveryProofs] = useState<Record<string, File | undefined>>({});
  const [cashCollected, setCashCollected] = useState<Record<string, boolean>>({});
  const [cameraJobId, setCameraJobId] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState('');
  const cameraVideoRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const handleLicenseStatusChange = useCallback((verified: boolean, loaded: boolean) => {
    setLicenseVerified(verified);
    setLicenseStatusLoaded(loaded);
  }, []);

  const stopCamera = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    if (!cameraJobId) {
      stopCamera();
      return;
    }

    let cancelled = false;
    setCameraError('');

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('A live camera is not available in this browser. Use HTTPS or open Thriftsync in a supported browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        cameraStreamRef.current = stream;
        if (cameraVideoRef.current) {
          cameraVideoRef.current.srcObject = stream;
          await cameraVideoRef.current.play();
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Camera permission is required. Allow camera access, then try again.'
          : 'Could not start the rear camera. Check that it is not being used by another app.';
        setCameraError(message);
      }
    }

    void startCamera();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [cameraJobId, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const loadJobs = useCallback(async () => {
    if (!user || profile?.role !== 'courier') {
      setJobs([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    const { data: jobData, error: jobError } = await supabase
      .from('delivery_jobs')
      .select('id, order_id, status, tracking_code, created_at, delivery_proof_path')
      .eq('courier_id', user.id)
      .order('created_at', { ascending: false });
    if (jobError) {
      setLoadError(`Could not load assigned deliveries: ${jobError.message}`);
      setLoading(false);
      return;
    }

    const assignedJobs = (jobData || []) as Pick<DeliveryJob, 'id' | 'order_id' | 'status' | 'tracking_code' | 'created_at' | 'delivery_proof_path'>[];
    if (assignedJobs.length === 0) {
      setJobs([]);
      setLoading(false);
      return;
    }

    const orderIds = assignedJobs.map((job) => job.order_id);
    const jobIds = assignedJobs.map((job) => job.id);
    const [{ data: orderData, error: orderError }, { data: eventData, error: eventError }] = await Promise.all([
      supabase
        .from('orders')
        .select('id, amount, payment_method, shipping_address, status, listings(title), boutiques(name)')
        .in('id', orderIds),
      supabase
        .from('delivery_job_events')
        .select('id, delivery_job_id, event_type, note, created_at')
        .in('delivery_job_id', jobIds)
        .order('created_at', { ascending: true }),
    ]);

    if (orderError || eventError) {
      setLoadError(`Could not load delivery details: ${(orderError || eventError)?.message}`);
      setLoading(false);
      return;
    }

    const orderMap = new Map((orderData as CourierOrder[] || []).map((order) => [order.id, order]));
    const eventsByJob = new Map<string, CourierJob['events']>();
    (eventData || []).forEach((event) => {
      const current = eventsByJob.get(event.delivery_job_id) || [];
      current.push(event as CourierJob['events'][number]);
      eventsByJob.set(event.delivery_job_id, current);
    });

    setJobs(assignedJobs.flatMap((job) => {
      const order = orderMap.get(job.order_id);
      return order ? [{ ...job, order, events: eventsByJob.get(job.id) || [] }] : [];
    }));
    setLoading(false);
  }, [user, profile?.role]);

  useEffect(() => {
    if (authLoading || !licenseStatusLoaded) return;
    if (licenseVerified) {
      void loadJobs();
    } else {
      setJobs([]);
      setLoadError(null);
      setLoading(false);
    }
  }, [authLoading, licenseStatusLoaded, licenseVerified, loadJobs]);

  async function runAction(jobId: string, operation: () => PromiseLike<RpcResponse>) {
    setActionLoadingId(jobId);
    setActionErrors((current) => ({ ...current, [jobId]: '' }));
    try {
      const { data, error } = await operation();
      if (error) throw new Error(error.message);
      const result = (data as ActionResult[] | null)?.[0];
      if (!result?.success) throw new Error(result?.message || 'Could not update this delivery.');
      await loadJobs();
      setPickupCodes((current) => ({ ...current, [jobId]: '' }));
      setDeliveryCodes((current) => ({ ...current, [jobId]: '' }));
    } catch (error) {
      setActionErrors((current) => ({
        ...current,
        [jobId]: error instanceof Error ? error.message : 'Could not update this delivery.',
      }));
    } finally {
      setActionLoadingId(null);
    }
  }

  function closeCamera() {
    stopCamera();
    setCameraJobId(null);
  }

  function handleHandoffQrScan(value: string) {
    const target = handoffScanTarget;
    if (!target) return;
    const code = value.trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(code)) {
      setActionErrors((current) => ({ ...current, [target.jobId]: 'This QR code is not a valid ThriftSync handoff code.' }));
      setHandoffScanTarget(null);
      return;
    }

    if (target.kind === 'pickup') {
      setPickupCodes((current) => ({ ...current, [target.jobId]: code }));
    } else {
      setDeliveryCodes((current) => ({ ...current, [target.jobId]: code }));
    }
    setActionErrors((current) => ({ ...current, [target.jobId]: '' }));
    setHandoffScanTarget(null);
  }

  async function captureDeliveryProof(jobId: string) {
    const video = cameraVideoRef.current;
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
      setCameraError('The camera is still starting. Wait a moment, then capture.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      setCameraError('Could not capture the photo in this browser.');
      return;
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.92);
    });
    if (!blob) {
      setCameraError('Could not capture the photo. Try again.');
      return;
    }

    const photo = new File([blob], `delivery-proof-${Date.now()}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    setDeliveryProofs((current) => ({ ...current, [jobId]: photo }));
    setActionErrors((current) => ({ ...current, [jobId]: '' }));
    closeCamera();
  }

  async function confirmDelivery(event: FormEvent<HTMLFormElement>, job: CourierJob) {
    event.preventDefault();
    const proofFile = deliveryProofs[job.id];
    if (!user || !proofFile) {
      setActionErrors((current) => ({ ...current, [job.id]: 'Take a delivery proof photo before confirming.' }));
      return;
    }

    setActionLoadingId(job.id);
    setActionErrors((current) => ({ ...current, [job.id]: '' }));
    let uploadedPath: string | null = null;
    const proofPath = `${job.id}/${user.id}/${crypto.randomUUID()}.jpg`;

    try {
      const proofImage = await resizeImage(proofFile, 1200, 1600, 0.82);
      if (proofImage.size > 8 * 1024 * 1024) {
        throw new Error('The photo is too large after compression. Take another photo and try again.');
      }

      const { error: uploadError } = await supabase.storage
        .from('delivery-proof')
        .upload(proofPath, proofImage, { contentType: 'image/jpeg', upsert: false });
      if (uploadError) throw new Error(`Could not upload the delivery photo: ${uploadError.message}`);
      uploadedPath = proofPath;

      const { data, error } = await supabase.rpc('courier_confirm_delivery_with_proof', {
        p_delivery_job_id: job.id,
        p_delivery_code: deliveryCodes[job.id] || '',
        p_cash_collected: job.order.payment_method === 'cash_on_delivery' && !!cashCollected[job.id],
        p_proof_path: proofPath,
      });
      if (error) throw new Error(error.message);
      const result = (data as ActionResult[] | null)?.[0];
      if (!result?.success) throw new Error(result?.message || 'Could not confirm this delivery.');

      uploadedPath = null;
      await loadJobs();
      setDeliveryCodes((current) => ({ ...current, [job.id]: '' }));
      setDeliveryProofs((current) => ({ ...current, [job.id]: undefined }));
    } catch (error) {
      let message = error instanceof Error ? error.message : 'Could not confirm this delivery.';
      if (uploadedPath) {
        try {
          const { error: cleanupError } = await supabase.storage.from('delivery-proof').remove([uploadedPath]);
          if (cleanupError) {
            message = `${message} The uploaded photo could not be removed: ${cleanupError.message}`;
          }
        } catch (cleanupError) {
          message = `${message} The uploaded photo could not be removed: ${
            cleanupError instanceof Error ? cleanupError.message : 'Unexpected storage error.'
          }`;
        }
      }
      setActionErrors((current) => ({ ...current, [job.id]: message }));
    } finally {
      setActionLoadingId(null);
    }
  }

  async function simulateVerifiedLicense() {
    if (!user || profile?.role !== 'courier') return;

    setDemoBypassSubmitting(true);
    setDemoBypassError(null);
    try {
      const { data, error } = await supabase.functions.invoke<{
        success: boolean;
        verifiedExpiresOn: string;
      }>('simulate-courier-license', { body: {} });
      if (error) throw new Error(error.message);
      if (!data?.success || !data.verifiedExpiresOn) {
        throw new Error('The simulated license approval was not confirmed.');
      }

      setLicenseVerified(true);
      setLicenseStatusLoaded(true);
      setLicenseRefreshToken((current) => current + 1);
    } catch (error) {
      setDemoBypassError(error instanceof Error
        ? error.message
        : 'Could not simulate the courier license approval.');
    } finally {
      setDemoBypassSubmitting(false);
    }
  }

  const activeJobs = jobs.filter((job) => job.status !== 'delivered' && job.status !== 'cancelled');
  const completedJobs = jobs.filter((job) => job.status === 'delivered' || job.status === 'cancelled');
  const visibleJobs = deliveryTab === 'active' ? activeJobs : completedJobs;

  if (authLoading) {
    return <div className="mx-auto max-w-4xl px-4 py-16 text-center text-ink-500">Loading…</div>;
  }
  if (!user) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <Truck className="mx-auto mb-4 h-12 w-12 text-ink-300" />
        <h1 className="mb-2 font-serif text-xl font-bold text-ink-900">Courier sign-in required</h1>
        <p className="mb-4 text-sm text-ink-500">Sign in with the driver account linked by your seller.</p>
        <button type="button" onClick={() => navigate({ name: 'auth' })} className="btn-primary">Sign In</button>
      </div>
    );
  }
  if (profile?.role !== 'courier') {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <Truck className="mx-auto mb-4 h-12 w-12 text-ink-300" />
        <h1 className="mb-2 font-serif text-xl font-bold text-ink-900">Courier access required</h1>
        <p className="text-sm text-ink-500">Only courier accounts invited or linked by a seller can open assigned deliveries.</p>
      </div>
    );
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wider text-terracotta-600">Courier workspace</p>
          <h1 className="font-serif text-3xl font-bold text-ink-900">My Deliveries</h1>
          <p className="mt-1 text-sm text-ink-500">An approved, unexpired driver license is required before you can access delivery assignments.</p>
        </div>
        {licenseStatusLoaded && licenseVerified && (
          <button type="button" onClick={() => void loadJobs()} disabled={loading} className="btn-secondary text-sm">
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </div>
      <CourierLicenseVerificationPanel
        onStatusChange={handleLicenseStatusChange}
        refreshToken={licenseRefreshToken}
      />
      {demoLicenseBypassEnabled && (
        <div className="mb-6">
          <button
            type="button"
            onClick={() => void simulateVerifiedLicense()}
            disabled={demoBypassSubmitting}
            className="btn-secondary text-xs"
          >
            {demoBypassSubmitting ? 'Applying simulation…' : 'Simulate Verified License (Dev Test)'}
          </button>
          <p className="mt-1 text-[11px] text-ink-500">
            Test only. No real driver license is uploaded or verified.
          </p>
          {demoBypassError && (
            <p role="alert" className="mt-2 text-xs text-terracotta-700">{demoBypassError}</p>
          )}
        </div>
      )}
      {!licenseStatusLoaded ? (
        <p className="py-8 text-center text-sm text-ink-500">Checking driver license approval…</p>
      ) : !licenseVerified ? (
        <div className="card mb-4 p-4 text-sm text-ink-600">
          Delivery access is locked until a system administrator approves a current driver license.
        </div>
      ) : (
        <>
          {loadError && <p role="alert" className="mb-4 rounded-lg bg-terracotta-50 p-3 text-sm text-terracotta-700">{loadError}</p>}
          <div className="mb-4 flex gap-2 border-b border-ink-100" role="tablist" aria-label="Delivery status">
            <button
              type="button"
              role="tab"
              id="active-deliveries-tab"
              aria-controls="delivery-list-panel"
              aria-selected={deliveryTab === 'active'}
              onClick={() => setDeliveryTab('active')}
              className={cn(
                'border-b-2 px-3 py-2 text-sm font-medium',
                deliveryTab === 'active' ? 'border-terracotta-600 text-terracotta-700' : 'border-transparent text-ink-500 hover:text-ink-800',
              )}
            >
              Active Deliveries <span className="ml-1 text-xs">{activeJobs.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="completed-deliveries-tab"
              aria-controls="delivery-list-panel"
              aria-selected={deliveryTab === 'completed'}
              onClick={() => setDeliveryTab('completed')}
              className={cn(
                'border-b-2 px-3 py-2 text-sm font-medium',
                deliveryTab === 'completed' ? 'border-terracotta-600 text-terracotta-700' : 'border-transparent text-ink-500 hover:text-ink-800',
              )}
            >
              Completed <span className="ml-1 text-xs">{completedJobs.length}</span>
            </button>
          </div>
          <div
            id="delivery-list-panel"
            role="tabpanel"
            aria-labelledby={deliveryTab === 'active' ? 'active-deliveries-tab' : 'completed-deliveries-tab'}
          >
            {loading && jobs.length === 0 ? (
              <p className="py-12 text-center text-sm text-ink-500">Loading assigned deliveries…</p>
            ) : loadError && jobs.length === 0 ? null : visibleJobs.length === 0 ? (
              <div className="card py-12 text-center">
                <Package className="mx-auto mb-3 h-10 w-10 text-ink-300" />
                <p className="font-medium text-ink-800">
                  {deliveryTab === 'active' ? 'No active deliveries' : 'No completed deliveries yet'}
                </p>
                <p className="mt-1 text-sm text-ink-500">
                  {deliveryTab === 'active'
                    ? 'New assignments from your seller will appear here.'
                    : 'Finished deliveries will appear here.'}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
              {visibleJobs.map((job) => {
                const selectedMobileTab = mobileCardTabs[job.id] || 'actions';
                const actionsTabId = `delivery-actions-tab-${job.id}`;
                const chatTabId = `delivery-chat-tab-${job.id}`;
                const actionsPanelId = `delivery-actions-panel-${job.id}`;
                const chatPanelId = `delivery-chat-panel-${job.id}`;

                return (
                  <article key={job.id} className="card p-4 sm:p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-ink-400">Assigned {formatTimeAgo(job.created_at)}</p>
                      <span className={cn(
                        'badge',
                        job.status === 'delivered' ? 'bg-sage-100 text-sage-700' : 'bg-gold-50 text-gold-700',
                      )}>
                        {STATUS_LABELS[job.status]}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-ink-50 p-1 md:hidden" role="tablist" aria-label="Delivery details">
                      <button
                        type="button"
                        role="tab"
                        id={actionsTabId}
                        aria-controls={actionsPanelId}
                        aria-selected={selectedMobileTab === 'actions'}
                        onClick={() => setMobileCardTabs((current) => ({ ...current, [job.id]: 'actions' }))}
                        className={cn(
                          'rounded-md px-2 py-2 text-xs font-medium',
                          selectedMobileTab === 'actions' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500',
                        )}
                      >
                        Action &amp; Handover
                      </button>
                      <button
                        type="button"
                        role="tab"
                        id={chatTabId}
                        aria-controls={chatPanelId}
                        aria-selected={selectedMobileTab === 'chat'}
                        onClick={() => setMobileCardTabs((current) => ({ ...current, [job.id]: 'chat' }))}
                        className={cn(
                          'rounded-md px-2 py-2 text-xs font-medium',
                          selectedMobileTab === 'chat' ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500',
                        )}
                      >
                        Chat &amp; Tracking
                      </button>
                    </div>

                    <div className="mt-4 grid gap-6 md:grid-cols-2">
                      <section
                        id={actionsPanelId}
                        role="tabpanel"
                        aria-labelledby={actionsTabId}
                        className={cn('min-w-0', selectedMobileTab === 'actions' ? 'block' : 'hidden', 'md:block')}
                      >
                        <h3 className="mb-2 hidden text-sm font-semibold text-ink-800 md:block">
                          Action &amp; Handover
                        </h3>
                        <div>
                          <h2 className="font-serif text-xl font-bold text-ink-900">
                            {job.order.listings?.[0]?.title || 'Marketplace item'}
                          </h2>
                          <p className="mt-1 text-sm text-ink-600">
                            {job.order.boutiques?.[0]?.name || 'Seller'} · {formatPrice(Number(job.order.amount))}
                          </p>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-y border-ink-100 py-3 text-xs text-ink-600">
                          <span className="font-mono">Tracking: {job.tracking_code}</span>
                          <span>Order total: {formatPrice(Number(job.order.amount))}</span>
                          {job.order.payment_method === 'cash_on_delivery' && (
                            <span className="font-semibold text-blue-700">Cash on delivery</span>
                          )}
                        </div>
                        {job.order.shipping_address && (
                          <p className="mt-3 flex items-start gap-2 text-sm text-ink-700">
                            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" />
                            <span>{job.order.shipping_address}</span>
                          </p>
                        )}
                        {job.order.payment_method === 'cash_on_delivery' && (
                          <p className="mt-2 text-xs text-ink-500">
                            If the buyer pays cash, confirm collection at handoff. This records collection for the order; it does not transfer or remit funds.
                          </p>
                        )}

                        {job.status === 'assigned' && (
                          <button
                            type="button"
                            onClick={() => void runAction(job.id, () => supabase.rpc('courier_accept_delivery', { p_delivery_job_id: job.id }))}
                            disabled={actionLoadingId === job.id}
                            className="btn-primary mt-4 inline-flex items-center gap-2 text-sm"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            {actionLoadingId === job.id ? 'Saving…' : 'Accept delivery'}
                          </button>
                        )}

                        {job.status === 'accepted' && (
                          <form
                            className="mt-4 flex flex-col gap-2"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void runAction(job.id, () => supabase.rpc('courier_confirm_delivery_pickup', {
                                p_delivery_job_id: job.id,
                                p_pickup_code: pickupCodes[job.id] || '',
                              }));
                            }}
                          >
                            <input
                              value={pickupCodes[job.id] || ''}
                              onChange={(event) => setPickupCodes((current) => ({
                                ...current,
                                [job.id]: event.target.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 12),
                              }))}
                              placeholder="12-character seller pickup code"
                              aria-label="Seller pickup code"
                              pattern="[A-F0-9]{12}"
                              maxLength={12}
                              required
                              className="input-field min-w-0 font-mono text-sm uppercase"
                            />
                            <div className="flex flex-col gap-2 sm:flex-row">
                              <button
                                type="button"
                                onClick={() => {
                                  closeCamera();
                                  setHandoffScanTarget({ jobId: job.id, kind: 'pickup' });
                                }}
                                className="btn-secondary inline-flex items-center justify-center gap-2 text-sm"
                              >
                                <Camera className="h-4 w-4" /> Scan QR
                              </button>
                              <button type="submit" disabled={actionLoadingId === job.id} className="btn-primary inline-flex items-center justify-center gap-2 text-sm">
                                <KeyRound className="h-4 w-4" />
                                {actionLoadingId === job.id ? 'Verifying…' : 'Confirm parcel pickup'}
                              </button>
                            </div>
                          </form>
                        )}

                        {job.status === 'picked_up' && (
                          <button
                            type="button"
                            onClick={() => void runAction(job.id, () => supabase.rpc('courier_start_delivery', { p_delivery_job_id: job.id }))}
                            disabled={actionLoadingId === job.id}
                            className="btn-primary mt-4 inline-flex items-center gap-2 text-sm"
                          >
                            <Truck className="h-4 w-4" />
                            {actionLoadingId === job.id ? 'Saving…' : 'Start delivery'}
                          </button>
                        )}

                        {job.status === 'in_transit' && (
                          <form
                            className="mt-4 space-y-3"
                            onSubmit={(event) => void confirmDelivery(event, job)}
                          >
                            <div>
                              <button
                                type="button"
                                onClick={() => {
                                  setHandoffScanTarget(null);
                                  setCameraError('');
                                  setCameraJobId(job.id);
                                }}
                                className="btn-secondary inline-flex items-center gap-2 text-sm"
                              >
                                <Camera className="h-4 w-4" />
                                {deliveryProofs[job.id] ? 'Retake delivery photo' : 'Take delivery proof photo'}
                              </button>
                              <p className="mt-1 text-xs text-ink-500">
                                A fresh photo is required and must be taken with this device camera. Gallery photos are not accepted.
                              </p>
                              {deliveryProofs[job.id] && (
                                <p className="mt-1 text-xs text-sage-700">Camera photo ready</p>
                              )}
                            </div>
                            <div className="space-y-2">
                              <label className="block text-xs font-medium text-ink-700" htmlFor={`delivery-code-${job.id}`}>
                                12-Character Buyer Delivery Code
                              </label>
                              <input
                                id={`delivery-code-${job.id}`}
                                value={deliveryCodes[job.id] || ''}
                                onChange={(event) => setDeliveryCodes((current) => ({
                                  ...current,
                                  [job.id]: event.target.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 12),
                                }))}
                                placeholder="Enter delivery code"
                                aria-label="Buyer delivery code"
                                pattern="[A-F0-9]{12}"
                                maxLength={12}
                                required
                                className="input-field min-w-0 font-mono text-sm uppercase"
                              />
                            </div>
                            <div className="flex flex-col gap-2 sm:flex-row">
                              <button
                                type="button"
                                onClick={() => {
                                  closeCamera();
                                  setHandoffScanTarget({ jobId: job.id, kind: 'delivery' });
                                }}
                                className="btn-secondary inline-flex items-center justify-center gap-2 text-sm"
                              >
                                <Camera className="h-4 w-4" /> Scan QR
                              </button>
                              <button
                                type="submit"
                                disabled={actionLoadingId === job.id || !deliveryProofs[job.id]}
                                className="btn-primary inline-flex items-center justify-center gap-2 text-sm"
                              >
                                <CheckCircle2 className="h-4 w-4" />
                                {actionLoadingId === job.id ? 'Uploading and confirming…' : 'Confirm delivery'}
                              </button>
                            </div>
                            {job.order.payment_method === 'cash_on_delivery' && (
                              <label className="flex items-start gap-2 text-xs text-ink-600">
                                <input
                                  type="checkbox"
                                  checked={!!cashCollected[job.id]}
                                  onChange={(event) => setCashCollected((current) => ({ ...current, [job.id]: event.target.checked }))}
                                  required
                                  className="mt-0.5"
                                />
                                I collected {formatPrice(Number(job.order.amount))} from the buyer.
                              </label>
                            )}
                          </form>
                        )}

                        {job.delivery_proof_path && (
                          <div className="mt-4">
                            <DeliveryProofImage path={job.delivery_proof_path} />
                          </div>
                        )}
                        {actionErrors[job.id] && (
                          <p role="alert" className="mt-3 rounded-lg bg-terracotta-50 p-3 text-xs text-terracotta-700">
                            {actionErrors[job.id]}
                          </p>
                        )}
                      </section>

                      <section
                        id={chatPanelId}
                        role="tabpanel"
                        aria-labelledby={chatTabId}
                        className={cn('min-w-0', selectedMobileTab === 'chat' ? 'block' : 'hidden', 'md:block')}
                      >
                        <div className={cn(
                          'flex flex-col rounded-xl border border-ink-100 bg-white p-3',
                          job.status === 'assigned' || job.status === 'cancelled' ? 'min-h-[88px]' : 'h-[380px]',
                        )}>
                          <h3 className="mb-1 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-800">
                            <MessageCircle className="h-4 w-4" /> Delivery chat
                          </h3>
                          {job.status === 'assigned' ? (
                            <p className="mt-2 text-xs text-ink-500">Chat becomes available after you accept the delivery.</p>
                          ) : job.status === 'cancelled' ? (
                            <p className="mt-2 text-xs text-ink-500">Chat is unavailable for a cancelled delivery.</p>
                          ) : (
                            <DeliveryChat
                              deliveryJobId={job.id}
                              participant="courier"
                              status={job.status}
                              embedded
                              showTitle={false}
                            />
                          )}
                        </div>

                        {job.events.length > 0 && (
                          <details className="mt-3 rounded-xl border border-ink-100 bg-white">
                            <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-ink-700">
                              <span className="inline-flex items-center gap-1.5">
                                <Clock className="h-3.5 w-3.5" /> Delivery progress
                              </span>
                              <span className="font-normal text-ink-500">{job.events.length} updates</span>
                            </summary>
                            <ol className="max-h-44 space-y-2 overflow-y-auto border-t border-ink-100 px-3 py-2">
                              {job.events.map((event) => (
                                <li key={event.id} className="text-xs text-ink-600">
                                  <span className="font-medium">{EVENT_LABELS[event.event_type]}</span>
                                  <span className="ml-2 text-ink-400">{new Date(event.created_at).toLocaleString()}</span>
                                  {event.note && <p className="mt-0.5 text-ink-500">{event.note}</p>}
                                </li>
                              ))}
                            </ol>
                          </details>
                        )}
                      </section>
                    </div>
                  </article>
                );
              })}
              </div>
            )}
          </div>
        </>
      )}
      {cameraJobId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/80 p-4" role="dialog" aria-modal="true" aria-label="Delivery proof camera">
          <div className="w-full max-w-lg rounded-2xl bg-white p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-semibold text-ink-900">Take delivery proof photo</h2>
              <button type="button" onClick={closeCamera} className="btn-secondary px-3 py-1 text-sm">
                Cancel
              </button>
            </div>
            <video
              ref={cameraVideoRef}
              autoPlay
              muted
              playsInline
              className="aspect-[4/3] w-full rounded-xl bg-ink-950 object-cover"
            />
            {cameraError && (
              <p role="alert" className="mt-3 rounded-lg bg-terracotta-50 p-3 text-xs text-terracotta-700">
                {cameraError}
              </p>
            )}
            <button
              type="button"
              onClick={() => void captureDeliveryProof(cameraJobId)}
              disabled={!!cameraError}
              className="btn-primary mt-3 inline-flex w-full items-center justify-center gap-2"
            >
              <Camera className="h-4 w-4" />
              Capture photo
            </button>
          </div>
        </div>
      )}
      {handoffScanTarget && (
        <HandoffQrScanner
          onScan={handleHandoffQrScan}
          onClose={() => setHandoffScanTarget(null)}
        />
      )}
    </main>
  );
}
