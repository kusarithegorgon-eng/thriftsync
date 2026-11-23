import { useEffect, useState } from 'react';
import { Upload, X, Camera, AlertTriangle, Check, Loader2, MapPin } from 'lucide-react';
import { supabase, type Boutique, type ImageMetadata, type ImageAngle, type Listing } from '@/lib/supabase';
import { resizeImage, CEBU_BARANGAYS, isWithinCebu, cn } from '@/lib/utils';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { FileDropzone } from '@/components/FileDropzone';

type UploadedImage = {
  url: string;
  angle: ImageAngle;
  is_flaw: boolean;
  caption: string;
};

const ANGLE_OPTIONS: { value: ImageAngle; label: string; required: boolean }[] = [
  { value: 'front', label: 'Front', required: true },
  { value: 'back', label: 'Back', required: true },
  { value: 'left', label: 'Left Side', required: false },
  { value: 'right', label: 'Right Side', required: false },
  { value: 'detail', label: 'Detail Shot', required: false },
  { value: 'flaw', label: 'Flaw / Damage', required: true },
  { value: 'tag', label: 'Brand Tag', required: false },
];

const STORE_HOUR_DAYS = [
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
  { key: 'sun', label: 'Sunday' },
];

const DEFAULT_STORE_HOURS: Record<string, string> = {
  mon: '10:00-20:00',
  tue: '10:00-20:00',
  wed: '10:00-20:00',
  thu: '10:00-20:00',
  fri: '10:00-20:00',
  sat: '10:00-20:00',
  sun: 'closed',
};

const STORE_HOUR_TIMES = Array.from({ length: 48 }, (_, index) => {
  const minutes = index * 30;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
});

function parseStoreHours(value: string) {
  const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(value);
  if (match && match[1] < match[2]) {
    return { opens: match[1], closes: match[2] };
  }
  return { opens: '10:00', closes: '20:00' };
}

function formatStoreTime(time: string) {
  const [hours, minutes] = time.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes).padStart(2, '0')} ${period}`;
}

function OperatingHoursRow({
  day,
  label,
  value,
  onChange,
}: {
  day: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const isClosed = value === 'closed';
  const { opens, closes } = parseStoreHours(value);

  return (
    <div className="flex items-center gap-2 text-xs text-ink-600">
      <span className="w-20 shrink-0">{label}</span>
      <select
        aria-label={`${label} operating status`}
        value={isClosed ? 'closed' : 'open'}
        onChange={(event) => onChange(event.target.value === 'closed' ? 'closed' : `${opens}-${closes}`)}
        className="input-field w-24 py-2 text-xs"
      >
        <option value="open">Open</option>
        <option value="closed">Closed</option>
      </select>
      {!isClosed && (
        <>
          <select
            aria-label={`${label} opening time`}
            value={opens}
            onChange={(event) => onChange(`${event.target.value}-${closes}`)}
            className="input-field min-w-0 flex-1 py-2 text-xs"
          >
            {STORE_HOUR_TIMES.filter((time) => time < closes).map((time) => (
              <option key={`${day}-open-${time}`} value={time}>{formatStoreTime(time)}</option>
            ))}
          </select>
          <span>to</span>
          <select
            aria-label={`${label} closing time`}
            value={closes}
            onChange={(event) => onChange(`${opens}-${event.target.value}`)}
            className="input-field min-w-0 flex-1 py-2 text-xs"
          >
            {STORE_HOUR_TIMES.filter((time) => time > opens).map((time) => (
              <option key={`${day}-close-${time}`} value={time}>{formatStoreTime(time)}</option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

export function SellPage({ listingId }: { listingId?: string }) {
  const { navigate } = useRouter();
  const { user } = useAuth();
  const [step, setStep] = useState<'intro' | 'boutique' | 'listing'>('intro');
  const [store, setStore] = useState<Pick<Boutique, 'id' | 'name'> | null>(null);
  const [storeLoading, setStoreLoading] = useState(true);
  const [editingListing, setEditingListing] = useState<Listing | null>(null);
  const [loadedListingId, setLoadedListingId] = useState<string | null>(null);
  const [originalImageUrls, setOriginalImageUrls] = useState<string[]>([]);
  const [canEditImageMetadata, setCanEditImageMetadata] = useState(false);
  const [boutiqueName, setBoutiqueName] = useState('');
  const [boutiqueTagline, setBoutiqueTagline] = useState('');
  const [boutiqueBio, setBoutiqueBio] = useState('');
  const [boutiqueBarangay, setBoutiqueBarangay] = useState('');
  const [boutiqueCity, setBoutiqueCity] = useState('Cebu City');
  const [boutiqueLat, setBoutiqueLat] = useState<number | null>(null);
  const [boutiqueLng, setBoutiqueLng] = useState<number | null>(null);
  const [boutiquePickup, setBoutiquePickup] = useState(false);
  const [boutiqueCourier, setBoutiqueCourier] = useState(true);
  const [boutiquePolicies, setBoutiquePolicies] = useState('');
  const [boutiqueOperatingHours, setBoutiqueOperatingHours] = useState<Record<string, string>>(DEFAULT_STORE_HOURS);
  const [hoursSaving, setHoursSaving] = useState(false);
  const [hoursError, setHoursError] = useState<string | null>(null);
  const [hoursSaved, setHoursSaved] = useState(false);

  const [listingTitle, setListingTitle] = useState('');
  const [listingDesc, setListingDesc] = useState('');
  const [listingPrice, setListingPrice] = useState('');
  const [listingEra, setListingEra] = useState('');
  const [listingCategory, setListingCategory] = useState('');
  const [listingCondition, setListingCondition] = useState('');
  const [defectDisclosure, setDefectDisclosure] = useState('');
  const [photoAttested, setPhotoAttested] = useState(false);
  const [listingMaterial, setListingMaterial] = useState('');
  const [listingType, setListingType] = useState<'fixed' | 'auction'>('fixed');
  const [barterEnabled, setBarterEnabled] = useState(false);
  const [auctionMode, setAuctionMode] = useState<'ENGLISH' | 'DUTCH'>('ENGLISH');
  const [auctionDays, setAuctionDays] = useState('7');
  const [incrementStep, setIncrementStep] = useState('');
  const [dutchStartPrice, setDutchStartPrice] = useState('');
  const [dutchFloorPrice, setDutchFloorPrice] = useState('');
  const [decrementRate, setDecrementRate] = useState('5');
  const [decrementInterval, setDecrementInterval] = useState('60');

  const [images, setImages] = useState<UploadedImage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  useEffect(() => {
    let cancelled = false;

    async function loadStore() {
      if (!user) {
        setStoreLoading(false);
        return;
      }
      const { data, error: storeError } = await supabase
        .from('boutiques')
        .select('id, name, operating_hours')
        .eq('seller_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (cancelled) return;
      if (storeError) {
        setError(storeError.message);
      } else if (data) {
        setStore(data as Pick<Boutique, 'id' | 'name'>);
        setBoutiqueOperatingHours({
          ...DEFAULT_STORE_HOURS,
          ...((data.operating_hours as Record<string, string>) || {}),
        });
        setStep('listing');
      }
      setStoreLoading(false);
    }

    loadStore();
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!listingId) {
      setEditingListing(null);
      setLoadedListingId(null);
      setOriginalImageUrls([]);
      setCanEditImageMetadata(false);
      return;
    }
    if (!user || !store) return;
    const boutiqueId = store.id;
    const currentListingId = listingId;

    let cancelled = false;
    async function loadListingForEdit() {
      setError(null);
      const { data, error: listingError } = await supabase
        .from('listings')
        .select('*')
        .eq('id', currentListingId)
        .eq('boutique_id', boutiqueId)
        .maybeSingle();
      if (cancelled) return;
      if (listingError) {
        setError(`Could not load this product for editing: ${listingError.message}`);
      } else if (!data) {
        setError('This product was not found in your boutique.');
      } else {
        const listing = data as Listing;
        const metadata = listing.image_metadata || [];
        const hasCompleteImageMetadata = metadata.length > 0
          && (listing.images || []).every((url) => metadata.some((image) => image.url === url));
        setEditingListing(listing);
        setListingTitle(listing.title);
        setListingDesc(listing.description || '');
        setListingPrice(String(listing.price));
        setListingEra(listing.era || '');
        setListingCategory(listing.category || '');
        setListingCondition(listing.condition_grade || '');
        setDefectDisclosure(listing.defect_disclosure || '');
        setPhotoAttested(!!listing.seller_photo_attested_at);
        setListingMaterial(listing.material || '');
        setListingType(listing.listing_type);
        setBarterEnabled(listing.barter_enabled);
        setAuctionMode(listing.auction_mode);
        setAuctionDays(String(listing.auction_duration_days || 7));
        setIncrementStep(listing.increment_step == null ? '' : String(listing.increment_step));
        setDutchStartPrice(listing.auction_start_price == null ? '' : String(listing.auction_start_price));
        setDutchFloorPrice(listing.dutch_floor_price == null ? '' : String(listing.dutch_floor_price));
        setDecrementRate(listing.decrement_rate == null ? '5' : String(listing.decrement_rate));
        setDecrementInterval(String(listing.decrement_interval_minutes || 60));
        setOriginalImageUrls(listing.images || []);
        setCanEditImageMetadata(hasCompleteImageMetadata);
        setImages(hasCompleteImageMetadata ? metadata.map((image) => ({
          url: image.url,
          angle: image.angle,
          is_flaw: image.is_flaw,
          caption: image.caption || '',
        })) : []);
        setStep('listing');
      }
      setLoadedListingId(currentListingId);
    }
    void loadListingForEdit();
    return () => { cancelled = true; };
  }, [listingId, store, user]);

  if (!user) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center animate-fade-in">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-ink-100 mb-4">
          <Upload className="w-8 h-8 text-ink-400" />
        </div>
        <h1 className="font-serif text-2xl font-bold text-ink-900 mb-2">Open your boutique</h1>
        <p className="text-sm text-ink-500 mb-6">Sign in to start selling vintage and one-of-a-kind goods on ThriftSync.</p>
        <button onClick={() => navigate({ name: 'auth' })} className="btn-primary">Sign In to Start Selling</button>
      </div>
    );
  }

  if (storeLoading || (listingId && store && loadedListingId !== listingId)) {
    return <div className="mx-auto max-w-3xl px-4 py-16 text-center text-sm text-ink-500">Loading product details…</div>;
  }

  if (listingId && (!store || !editingListing)) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center">
        <p role="alert" className="mb-4 text-sm text-terracotta-700">{error || 'This product cannot be edited from this account.'}</p>
        <button type="button" onClick={() => navigate({ name: 'dashboard' })} className="btn-secondary">Back to dashboard</button>
      </div>
    );
  }

  const barangays = CEBU_BARANGAYS.filter((b) => b.city === boutiqueCity);

  function handleBarangaySelect(name: string) {
    setBoutiqueBarangay(name);
    const b = CEBU_BARANGAYS.find((x) => x.name === name && x.city === boutiqueCity);
    if (b) {
      setBoutiqueLat(b.lat);
      setBoutiqueLng(b.lng);
    }
  }

  async function handleImageUpload(files: FileList, angle: ImageAngle) {
    setUploading(true);
    setUploadError(null);

    const file = files[0];
    if (!file) {
      setUploading(false);
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setUploadError('Image must be under 10MB');
      setUploading(false);
      return;
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setUploadError('Choose a JPG, PNG, or WebP image.');
      setUploading(false);
      return;
    }

    try {
      if (!user) throw new Error('Sign in to upload images.');
      const resized = await resizeImage(file, 1200, 1600, 0.85);
      const resizedFile = new File([resized], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' });

      const filePath = `${user.id}/${crypto.randomUUID()}.jpg`;
      const { error: storageError } = await supabase.storage
        .from('listing-images')
        .upload(filePath, resizedFile, { contentType: 'image/jpeg', upsert: false });
      if (storageError) throw storageError;
      const { data: { publicUrl } } = supabase.storage
        .from('listing-images')
        .getPublicUrl(filePath);
      const isFlaw = angle === 'flaw';
      setImages((prev) => {
        const filtered = prev.filter((img) => img.angle !== angle);
        return [...filtered, { url: publicUrl, angle, is_flaw: isFlaw, caption: '' }];
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload image');
    } finally {
      setUploading(false);
    }
  }

  function removeImage(angle: ImageAngle) {
    setImages((prev) => prev.filter((img) => img.angle !== angle));
  }

  function updateCaption(angle: ImageAngle, caption: string) {
    setImages((prev) => prev.map((img) => (img.angle === angle ? { ...img, caption } : img)));
  }

  const requiredAngles = ANGLE_OPTIONS.filter((a) => a.required);
  const hasAllRequired = requiredAngles.every((req) => images.some((img) => img.angle === req.value));
  const isEditingListing = Boolean(listingId && editingListing);

  async function handleCreateBoutique(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    setError(null);

    if (!boutiqueLat || !boutiqueLng) {
      setError('Please select a barangay to set your boutique coordinates within Cebu.');
      setSubmitting(false);
      return;
    }

    if (!isWithinCebu(boutiqueLat, boutiqueLng)) {
      setError('Boutique location must be within Cebu. Only Cebu-based boutiques are supported.');
      setSubmitting(false);
      return;
    }

    const { data, error: boutiqueError } = await supabase
      .from('boutiques')
      .insert({
        seller_id: user.id,
        name: boutiqueName,
        slug: boutiqueName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '-' + Date.now().toString(36).slice(-4),
        tagline: boutiqueTagline,
        bio: boutiqueBio,
        location: `${boutiqueBarangay}, ${boutiqueCity}, Cebu`,
        lat: boutiqueLat,
        lng: boutiqueLng,
        barangay: boutiqueBarangay,
        pickup_available: boutiquePickup,
        courier_delivery: boutiqueCourier,
        policies: boutiquePolicies,
        operating_hours: boutiqueOperatingHours,
        rating_avg: 0,
        rating_count: 0,
      })
      .select()
      .maybeSingle();

    if (boutiqueError) {
      setError(boutiqueError.message);
      setSubmitting(false);
      return;
    }

    if (data) {
      setStore({ id: data.id, name: data.name });
      setStep('listing');
    }
    setSubmitting(false);
  }

  async function saveOperatingHours() {
    if (!store) return;
    setHoursSaving(true);
    setHoursError(null);
    setHoursSaved(false);
    const { error: updateError } = await supabase
      .from('boutiques')
      .update({ operating_hours: boutiqueOperatingHours })
      .eq('id', store.id);
    if (updateError) {
      setHoursError(updateError.message);
    } else {
      setHoursSaved(true);
    }
    setHoursSaving(false);
  }

  async function handleCreateListing(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    setError(null);

    if (!isEditingListing && !hasAllRequired) {
      setError('Please upload all required photos: Front, Back, and Flaw/Damage.');
      setSubmitting(false);
      return;
    }
    if (!listingCategory) {
      setError('Choose a product category.');
      setSubmitting(false);
      return;
    }
    if (!listingCondition) {
      setError('Choose a product condition.');
      setSubmitting(false);
      return;
    }
    if (defectDisclosure.trim().length < 5 || defectDisclosure.trim().length > 2000) {
      setError('Describe known defects or enter “No known defects.”');
      setSubmitting(false);
      return;
    }
    if (!photoAttested) {
      setError('Confirm that the photos show this specific item and are not stock images.');
      setSubmitting(false);
      return;
    }
    if (isEditingListing && canEditImageMetadata && images.length === 0) {
      setError('Keep at least one product photo.');
      setSubmitting(false);
      return;
    }

    if (!store) {
      setError('Create your storefront before adding products.');
      setSubmitting(false);
      return;
    }

    const imageUrls = isEditingListing && !canEditImageMetadata
      ? originalImageUrls
      : images.map((img) => img.url);
    const imageMeta: ImageMetadata[] | null = isEditingListing && !canEditImageMetadata
      ? editingListing?.image_metadata || null
      : images.map((img) => ({
        url: img.url,
        angle: img.angle,
        is_flaw: img.is_flaw,
        caption: img.caption || undefined,
      }));

    const isAuction = listingType === 'auction';
    const isDutch = isAuction && auctionMode === 'DUTCH';
    const startingPrice = Number(listingPrice);
    const durationDays = Number(auctionDays);

    if (!Number.isFinite(startingPrice) || startingPrice <= 0) {
      setError('Enter a starting price greater than zero.');
      setSubmitting(false);
      return;
    }
    if (isAuction && (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 30)) {
      setError('Auction duration must be between 1 and 30 days.');
      setSubmitting(false);
      return;
    }
    if (isDutch) {
      const startPrice = Number(dutchStartPrice);
      const floorPrice = Number(dutchFloorPrice);
      const rate = Number(decrementRate);
      const interval = Number(decrementInterval);
      if (!Number.isFinite(startPrice) || !Number.isFinite(floorPrice) || floorPrice <= 0 || startPrice <= floorPrice) {
        setError('Dutch auction start price must be greater than a positive floor price.');
        setSubmitting(false);
        return;
      }
      if (!Number.isFinite(rate) || rate <= 0 || rate > 100 || !Number.isInteger(interval) || interval < 5) {
        setError('Set a price-drop rate greater than 0 and at most 100%, and an interval of at least 5 minutes.');
        setSubmitting(false);
        return;
      }
    } else if (isAuction && incrementStep && (!Number.isFinite(Number(incrementStep)) || Number(incrementStep) <= 0)) {
      setError('The minimum bid increment must be greater than zero.');
      setSubmitting(false);
      return;
    }

    const listingValues = {
      title: listingTitle,
      description: listingDesc,
      price: startingPrice,
      era: listingEra || null,
      category: listingCategory || null,
      condition_grade: listingCondition || null,
      defect_disclosure: defectDisclosure.trim(),
      seller_photo_attested_at: new Date().toISOString(),
      material: listingMaterial || null,
      images: imageUrls,
      image_metadata: imageMeta,
      listing_type: listingType,
      barter_enabled: listingType === 'fixed' && barterEnabled,
      auction_mode: isAuction ? auctionMode : 'ENGLISH',
      auction_duration_days: isAuction ? durationDays : null,
      auction_end_at: isAuction
        ? isEditingListing && editingListing?.auction_duration_days === durationDays && editingListing.auction_end_at
          ? editingListing.auction_end_at
          : new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString()
        : null,
      auction_start_price: isDutch ? parseFloat(dutchStartPrice) : null,
      reserve_price: isAuction && !isDutch ? parseFloat(listingPrice) : null,
      increment_step: isAuction && !isDutch && incrementStep ? parseFloat(incrementStep) : null,
      decrement_rate: isDutch ? parseFloat(decrementRate) : null,
      decrement_interval_minutes: isDutch ? parseInt(decrementInterval) : 60,
      current_dutch_price: isDutch ? parseFloat(dutchStartPrice) : null,
      dutch_floor_price: isDutch ? parseFloat(dutchFloorPrice) : null,
    };

    let listingError: { message: string } | null;
    if (isEditingListing && editingListing) {
      const { data, error: updateError } = await supabase
        .from('listings')
        .update(listingValues)
        .eq('id', editingListing.id)
        .eq('boutique_id', store.id)
        .select('id')
        .maybeSingle();
      listingError = updateError || (!data ? { message: 'This listing could not be updated. Refresh and try again.' } : null);
    } else {
      const { error: insertError } = await supabase
        .from('listings')
        .insert({
          ...listingValues,
          boutique_id: store.id,
          status: 'draft',
          moderation_status: 'pending_review',
          sku: 'TS-' + Date.now().toString(36).slice(-6).toUpperCase(),
          coa_verified: false,
          views: 0,
        });
      listingError = insertError;
    }

    if (listingError) {
      setError(listingError.message);
      setSubmitting(false);
      return;
    }

    setSuccess(true);
    setSubmitting(false);
  }

  if (success) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-20 text-center animate-fade-in">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-sage-100 mb-4">
          <Check className="w-8 h-8 text-sage-600" />
        </div>
        <h1 className="font-serif text-2xl font-bold text-ink-900 mb-2">
          {isEditingListing ? 'Product Changes Submitted for Review' : 'Product Submitted for Review!'}
        </h1>
        <p className="text-sm text-ink-500 mb-6">
          {isEditingListing
            ? 'Your changes were saved. The product is hidden from buyers until an administrator reviews the updated listing.'
            : 'Your item has been submitted for admin review. Once approved, it will be live on ThriftSync and visible to buyers in Cebu. This usually takes less than 24 hours.'}
        </p>
        <div className="flex gap-3 justify-center">
          <button onClick={() => navigate({ name: 'dashboard' })} className="btn-primary">Go to Dashboard</button>
          {!isEditingListing && <button
            onClick={() => {
              setSuccess(false);
              setListingTitle('');
              setListingDesc('');
              setListingPrice('');
              setListingEra('');
              setListingCategory('');
              setListingCondition('');
              setDefectDisclosure('');
              setPhotoAttested(false);
              setListingMaterial('');
              setListingType('fixed');
              setAuctionMode('ENGLISH');
              setAuctionDays('7');
              setIncrementStep('');
              setDutchStartPrice('');
              setDutchFloorPrice('');
              setDecrementRate('5');
              setDecrementInterval('60');
              setImages([]);
              setError(null);
              setUploadError(null);
            }}
            className="btn-secondary"
          >
            Add Another Product
          </button>}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-fade-in">
      {storeLoading && (
        <div className="card p-6 text-sm text-ink-500">Loading your storefront...</div>
      )}
      {!storeLoading && error && !store && step === 'intro' && (
        <div className="card p-6">
          <p className="text-sm text-terracotta-600">{error}</p>
        </div>
      )}
      {!storeLoading && step === 'intro' && (
        <>
          <div className="text-center mb-8">
            <h1 className="font-serif text-3xl font-bold text-ink-900 mb-2">Start Selling on ThriftSync</h1>
            <p className="text-sm text-ink-500">Join a community of Cebu-based vintage boutiques and reach collectors across Metro Cebu.</p>
          </div>
          <div className="card p-6">
            <div className="flex items-start gap-3 mb-4 p-3 bg-terracotta-50 rounded-lg border border-terracotta-200">
              <MapPin className="w-5 h-5 text-terracotta-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-terracotta-800">Cebu-Exclusive Marketplace</p>
                <p className="text-xs text-terracotta-600 mt-0.5">All boutiques and shipping are restricted to Cebu, Philippines. Local pickup and courier delivery only.</p>
              </div>
            </div>
            <button onClick={() => setStep('boutique')} className="w-full btn-primary py-3">
              {store ? 'List a New Item' : 'Get Started'}
            </button>
          </div>
        </>
      )}

      {!storeLoading && step === 'boutique' && (
        <div className="card p-6 animate-slide-down">
          <h2 className="font-serif text-xl font-bold text-ink-900 mb-1">Create Your Boutique</h2>
          <p className="text-sm text-ink-500 mb-5">Set up your storefront. Your boutique must be located in Cebu.</p>

          <form onSubmit={handleCreateBoutique} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Boutique Name *</label>
              <input type="text" value={boutiqueName} onChange={(e) => setBoutiqueName(e.target.value)} className="input-field" placeholder="e.g. Velvet & Vinyl" required />
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Tagline</label>
              <input type="text" value={boutiqueTagline} onChange={(e) => setBoutiqueTagline(e.target.value)} className="input-field" placeholder="A short description of your shop" />
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Bio</label>
              <textarea value={boutiqueBio} onChange={(e) => setBoutiqueBio(e.target.value)} className="input-field min-h-[80px] resize-none" placeholder="Tell buyers about your curation philosophy..." />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">City / Municipality *</label>
                <select value={boutiqueCity} onChange={(e) => { setBoutiqueCity(e.target.value); setBoutiqueBarangay(''); }} className="input-field">
                  {[...new Set(CEBU_BARANGAYS.map((b) => b.city))].map((city) => (
                    <option key={city} value={city}>{city}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Barangay *</label>
                <select value={boutiqueBarangay} onChange={(e) => handleBarangaySelect(e.target.value)} className="input-field" required>
                  <option value="">Select barangay...</option>
                  {barangays.map((b) => (
                    <option key={b.name} value={b.name}>{b.name}</option>
                  ))}
                </select>
              </div>
            </div>

            {boutiqueLat && boutiqueLng && (
              <div className="p-3 bg-sage-50 rounded-lg border border-sage-200 flex items-center gap-2">
                <Check className="w-4 h-4 text-sage-600" />
                <p className="text-xs text-sage-700">
                  Coordinates set: {boutiqueLat.toFixed(4)}, {boutiqueLng.toFixed(4)} — verified within Cebu
                </p>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={boutiquePickup} onChange={(e) => setBoutiquePickup(e.target.checked)} className="w-4 h-4 rounded border-ink-300 text-terracotta-500 focus:ring-terracotta-400" />
                <span className="text-sm text-ink-700">Offer local pickup at my boutique</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={boutiqueCourier} onChange={(e) => setBoutiqueCourier(e.target.checked)} className="w-4 h-4 rounded border-ink-300 text-terracotta-500 focus:ring-terracotta-400" />
                <span className="text-sm text-ink-700">Offer local courier delivery within Cebu</span>
              </label>
            </div>

            <div className="rounded-xl border border-ink-200 p-4">
              <h3 className="text-sm font-medium text-ink-900">Boutique operating hours</h3>
              <p className="mb-3 text-xs text-ink-500">Set weekly hours so Thrift Crawl visitors can check their arrival time.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {STORE_HOUR_DAYS.map(({ key, label }) => (
                  <OperatingHoursRow
                    key={key}
                    day={key}
                    label={label}
                    value={boutiqueOperatingHours[key] || DEFAULT_STORE_HOURS[key]}
                    onChange={(value) => setBoutiqueOperatingHours((current) => ({ ...current, [key]: value }))}
                  />
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Shop Policies</label>
              <textarea value={boutiquePolicies} onChange={(e) => setBoutiquePolicies(e.target.value)} className="input-field min-h-[60px] resize-none" placeholder="Return policy, pickup/delivery info, etc." />
            </div>

            {error && <p className="text-sm text-terracotta-600">{error}</p>}

            <button type="submit" disabled={submitting} className="w-full btn-primary py-3">
              {submitting ? 'Creating...' : 'Create Boutique & Continue'}
            </button>
          </form>
        </div>
      )}

      {!storeLoading && step === 'listing' && (
        <div className="card p-6 animate-slide-down">
          {store && (
            <section className="mb-6 rounded-xl border border-ink-200 p-4">
              <h2 className="text-sm font-medium text-ink-900">Boutique operating hours</h2>
              <p className="mb-3 text-xs text-ink-500">Keep these current so Thrift Crawl itineraries can warn visitors about closing times.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {STORE_HOUR_DAYS.map(({ key, label }) => (
                  <OperatingHoursRow
                    key={key}
                    day={key}
                    label={label}
                    value={boutiqueOperatingHours[key] || DEFAULT_STORE_HOURS[key]}
                    onChange={(value) => {
                      setHoursSaved(false);
                      setBoutiqueOperatingHours((current) => ({ ...current, [key]: value }));
                    }}
                  />
                ))}
              </div>
              <div className="mt-3 flex items-center justify-between gap-3">
                {hoursError ? <p role="alert" className="text-xs text-terracotta-600">{hoursError}</p> : hoursSaved ? <p className="text-xs text-sage-700">Hours saved.</p> : <span />}
                <button type="button" onClick={() => void saveOperatingHours()} disabled={hoursSaving} className="btn-secondary shrink-0 text-xs">
                  {hoursSaving ? 'Saving…' : 'Save hours'}
                </button>
              </div>
            </section>
          )}
          <div className="mb-5">
            <h2 className="font-serif text-xl font-bold text-ink-900 mb-1">
              {isEditingListing ? 'Edit Product Listing' : 'Add a Product'}
            </h2>
            <p className="text-sm text-ink-500">
              {isEditingListing
                ? `Update the details for ${editingListing?.title || 'this product'}. Saving changes sends it back for administrator review.`
                : `${store ? `Adding a product to ${store.name}.` : 'Upload a product for your new storefront.'} Each product gets its own listing in your store.`}
            </p>
          </div>

          <form onSubmit={handleCreateListing} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Item Title *</label>
              <input type="text" value={listingTitle} onChange={(e) => setListingTitle(e.target.value)} className="input-field" placeholder="e.g. Psychedelic Silk Caftan 1969" required />
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Description *</label>
              <textarea value={listingDesc} onChange={(e) => setListingDesc(e.target.value)} className="input-field min-h-[100px] resize-none" placeholder="Describe the item, its condition, provenance, and any notable details..." required />
            </div>

            {isEditingListing && !canEditImageMetadata ? (
              <div className="rounded-xl border border-ink-200 p-4">
                <p className="text-xs font-medium text-ink-700">Existing product photos are preserved</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {originalImageUrls.map((url) => (
                    <img key={url} src={url} alt="Product" className="h-20 w-16 rounded-lg object-cover" />
                  ))}
                </div>
                <p className="mt-2 text-[10px] text-ink-400">This older listing has no editable photo-angle metadata. Its photos will remain unchanged.</p>
              </div>
            ) : (
            <div className="border border-ink-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-ink-700 flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5" /> Product Photos *
                </label>
                <span className={cn('text-xs', hasAllRequired ? 'text-sage-600' : 'text-ink-400')}>
                  {hasAllRequired ? 'All required angles covered' : 'Front, Back & Flaw photos required'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {ANGLE_OPTIONS.map((opt) => {
                  const img = images.find((i) => i.angle === opt.value);
                  return (
                    <div key={opt.value} className="relative group">
                      <div className={cn(
                        'aspect-[3/4] rounded-lg border-2 overflow-hidden flex items-center justify-center bg-ink-50 transition-colors',
                        img ? 'border-sage-300' : opt.required ? 'border-terracotta-200 border-dashed' : 'border-ink-200 border-dashed',
                      )}>
                        {img ? (
                          <>
                            <img src={img.url} alt={opt.label} className="w-full h-full object-cover" />
                            <button
                              type="button"
                              onClick={() => removeImage(opt.value)}
                              className="absolute top-1 right-1 w-6 h-6 rounded-full bg-ink-900/70 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </>
                        ) : (
                          <FileDropzone
                            accept="image/jpeg,image/png,image/webp"
                            onFilesSelected={(selectedFiles) => void handleImageUpload(selectedFiles, opt.value)}
                            className="flex h-full w-full cursor-pointer flex-col items-center justify-center gap-1 p-2 text-center"
                            draggingClassName="rounded-lg bg-sage-50 ring-2 ring-sage-400"
                          >
                            {opt.required ? (
                              <Upload className="w-5 h-5 text-terracotta-400" />
                            ) : (
                              <Upload className="w-5 h-5 text-ink-300" />
                            )}
                            <span className={cn('text-[10px] font-medium', opt.required ? 'text-terracotta-600' : 'text-ink-400')}>
                              {opt.label}{opt.required ? ' *' : ''}
                            </span>
                            <span className="text-[9px] text-ink-400">Drop or browse</span>
                          </FileDropzone>
                        )}
                      </div>
                      {img && (
                        <input
                          type="text"
                          value={img.caption}
                          onChange={(e) => updateCaption(opt.value, e.target.value)}
                          placeholder="Caption (optional)"
                          className="w-full text-[10px] mt-1 px-2 py-1 rounded border border-ink-100 text-ink-600 focus:outline-none focus:border-ink-300"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              {uploading && (
                <div className="flex items-center gap-2 text-xs text-ink-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Uploading and resizing image...
                </div>
              )}
              {uploadError && (
                <p className="text-xs text-terracotta-600 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />{uploadError}
                </p>
              )}
              <p className="text-[10px] text-ink-400">
                Images are auto-resized to max 1200x1600px and uploaded to your store. Required: Front, Back, Flaw/Damage. Flaw photos document condition for vintage grading.
              </p>
            </div>
            )}
            <label className="flex items-start gap-2 rounded-lg border border-ink-100 bg-ink-50 p-3 text-xs text-ink-700">
              <input
                type="checkbox"
                checked={photoAttested}
                onChange={(event) => setPhotoAttested(event.target.checked)}
                required
                className="mt-0.5"
              />
              <span>I confirm these are current photos of this specific item, not stock or unrelated downloaded images.</span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Price (₱) *</label>
                <input type="number" step="0.01" value={listingPrice} onChange={(e) => setListingPrice(e.target.value)} className="input-field" placeholder="0.00" required />
              </div>
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Listing Type</label>
                <select value={listingType} onChange={(e) => setListingType(e.target.value as 'fixed' | 'auction')} className="input-field">
                  <option value="fixed">Fixed Price</option>
                  <option value="auction">Auction</option>
                </select>
              </div>
            </div>

            {listingType === 'fixed' && (
              <label className="flex items-start gap-3 rounded-lg border border-ink-200 p-3">
                <input
                  type="checkbox"
                  checked={barterEnabled}
                  onChange={(event) => setBarterEnabled(event.target.checked)}
                  className="mt-0.5 accent-ink-900"
                />
                <span>
                  <span className="block text-sm font-medium text-ink-800">Accept barter offers</span>
                  <span className="mt-0.5 block text-xs text-ink-500">
                    Other sellers may offer one of their own barter-enabled items. No cash top-ups.
                  </span>
                </span>
              </label>
            )}

            {listingType === 'auction' && (
              <div className="border border-ink-200 rounded-xl p-4 space-y-3 animate-slide-down">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-medium text-ink-700 mb-1.5 block">Auction Mode</label>
                    <select value={auctionMode} onChange={(e) => setAuctionMode(e.target.value as 'ENGLISH' | 'DUTCH')} className="input-field">
                      <option value="ENGLISH">English (Ascending Bids)</option>
                      <option value="DUTCH">Dutch (Descending Price)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-medium text-ink-700 mb-1.5 block">Duration (Days)</label>
                    <input type="number" value={auctionDays} onChange={(e) => setAuctionDays(e.target.value)} min="1" max="30" className="input-field" />
                  </div>
                </div>

                {auctionMode === 'ENGLISH' && (
                  <div>
                    <label className="text-xs font-medium text-ink-700 mb-1.5 block">Min Bid Increment (optional — leave blank for tier-based)</label>
                    <input type="number" step="0.01" value={incrementStep} onChange={(e) => setIncrementStep(e.target.value)} className="input-field" placeholder="Auto: ₱1/₱5/₱10/₱25/₱50 by tier" />
                    <p className="text-[10px] text-ink-400 mt-1">If blank, minimum increments apply: ₱1 (under ₱50), ₱5 (₱50–₱200), ₱10 (₱200–₱500), ₱25 (₱500–₱1K), ₱50 (₱1K+)</p>
                  </div>
                )}

                {auctionMode === 'DUTCH' && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">Start Price *</label>
                        <input type="number" step="0.01" value={dutchStartPrice} onChange={(e) => setDutchStartPrice(e.target.value)} className="input-field" placeholder="Price starts here" required />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">Floor Price *</label>
                        <input type="number" step="0.01" value={dutchFloorPrice} onChange={(e) => setDutchFloorPrice(e.target.value)} className="input-field" placeholder="Minimum price" required />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">Decrement Rate (%) *</label>
                        <input type="number" step="0.1" value={decrementRate} onChange={(e) => setDecrementRate(e.target.value)} className="input-field" placeholder="e.g. 5" required />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">Interval (minutes) *</label>
                        <input type="number" value={decrementInterval} onChange={(e) => setDecrementInterval(e.target.value)} min="5" className="input-field" placeholder="e.g. 60" required />
                      </div>
                    </div>
                    <p className="text-[10px] text-ink-400">Price drops by {decrementRate || '5'}% every {decrementInterval || '60'} minutes until someone claims it or the floor price is reached.</p>
                  </>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Era</label>
                <select value={listingEra} onChange={(e) => setListingEra(e.target.value)} className="input-field">
                  <option value="">Select era...</option>
                  {['1890s', '1920s', '1930s', '1950s', '1960s', '1970s', '1980s', '1990s', '2000s', '2010s', '2020s'].map((era) => <option key={era} value={era}>{era}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Category *</label>
                <select value={listingCategory} onChange={(e) => setListingCategory(e.target.value)} className="input-field" required>
                  <option value="">Select category...</option>
                  {['Apparel', 'Footwear', 'Accessories', 'Jewelry', 'Furniture', 'Home Decor', 'Electronics'].map((cat) => <option key={cat} value={cat}>{cat}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Condition *</label>
                <select value={listingCondition} onChange={(e) => setListingCondition(e.target.value)} className="input-field" required>
                  <option value="">Select condition...</option>
                  {['Mint', 'Excellent', 'Good', 'Fair', 'Distressed'].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Material</label>
                <input type="text" value={listingMaterial} onChange={(e) => setListingMaterial(e.target.value)} className="input-field" placeholder="e.g. Silk, Leather" />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Defect disclosure *</label>
              <textarea
                value={defectDisclosure}
                onChange={(event) => setDefectDisclosure(event.target.value)}
                maxLength={2000}
                minLength={5}
                required
                className="input-field min-h-[72px] resize-y"
                placeholder="Describe stains, wear, repairs, or damage. If none are known, write “No known defects.”"
              />
              <p className="mt-1 text-[10px] text-ink-400">
                This disclosure must match the flaw/damage photo. State “No known defects” if you found none.
              </p>
            </div>

            {error && <p className="text-sm text-terracotta-600">{error}</p>}

            <div className="flex gap-3">
              {isEditingListing && (
                <button type="button" onClick={() => navigate({ name: 'dashboard' })} className="btn-secondary flex-1 py-3">
                  Cancel
                </button>
              )}
              <button type="submit" disabled={submitting || uploading} className="btn-primary flex-1 py-3">
                {submitting ? (isEditingListing ? 'Saving…' : 'Publishing...') : isEditingListing ? 'Save Changes' : 'Publish Listing'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
