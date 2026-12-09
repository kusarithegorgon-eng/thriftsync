import { useEffect, useRef, useState } from 'react';
import { Upload, X, Camera, AlertTriangle, Check, Loader2, MapPin, Shield, FileText } from 'lucide-react';
import { supabase, type Boutique, type ImageMetadata, type ImageAngle, type Listing } from '@/lib/supabase';
import { resizeImage, CEBU_BARANGAYS, isWithinCebu, cn } from '@/lib/utils';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { FileDropzone } from '@/components/FileDropzone';
import { BoutiqueOperatingHoursFields, DEFAULT_STORE_HOURS } from '@/components/BoutiqueOperatingHoursFields';

type UploadedImage = {
  url: string;
  angle: ImageAngle;
  is_flaw: boolean;
  caption: string;
};

const PROHIBITED_CATEGORY_LABELS = [
  'Weapons & Explosives',
  'Drugs, Paraphernalia & Age-Restricted Vapes/Tobacco',
  'Sensitive IDs, Financial Cards & Restricted Official Insignia',
  'Alcohol & Age-Restricted Goods',
  'Restricted Medicines & Hazardous Materials',
  'Protected Wildlife & Cultural Property',
  'Explicit / Violent Content',
] as const;
type ProhibitedCategory = typeof PROHIBITED_CATEGORY_LABELS[number];

type ProductVisionSuggestions = {
  suggestedTitle: string | null;
  alternativeTitles: string[];
  suggestedDescription: string | null;
  detectedBrand: string | null;
  suggestedEra: string | null;
  suggestedMaterial: string | null;
  matchedPagesCount: number;
  moderationChecked: boolean;
  isProhibited: boolean;
  prohibitedCategory: ProhibitedCategory | null;
  prohibitedReason: string | null;
};

async function getFunctionErrorMessage(error: Error): Promise<string> {
  const context = 'context' in error ? error.context : null;
  if (!(context instanceof Response)) return error.message;

  try {
    const payload: unknown = await context.clone().json();
    if (
      typeof payload === 'object'
      && payload !== null
      && 'error' in payload
      && typeof payload.error === 'string'
    ) {
      return payload.error;
    }
  } catch {
    return error.message;
  }
  return error.message;
}

async function compressVisionImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 800 / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas context is unavailable.');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
    const separatorIndex = dataUrl.indexOf(',');
    if (separatorIndex < 0) throw new Error('Could not encode the compressed image.');
    return dataUrl.slice(separatorIndex + 1);
  } finally {
    bitmap.close();
  }
}

const ANGLE_OPTIONS: { value: ImageAngle; label: string; required: boolean }[] = [
  { value: 'front', label: 'Front', required: true },
  { value: 'back', label: 'Back', required: true },
  { value: 'left', label: 'Left Side', required: false },
  { value: 'right', label: 'Right Side', required: false },
  { value: 'detail', label: 'Detail Shot', required: false },
  { value: 'flaw', label: 'Flaw / Damage', required: false },
  { value: 'tag', label: 'Brand Tag', required: false },
];

const ERA_OPTIONS = [
  'Silent / Mid-Century (1940s–1950s)',
  'Baby Boomer / Retro (1960s–1970s)',
  'Gen X / Classic Vintage (1980s–1990s)',
  'Millennial / Y2K (1995–2005)',
  'Gen Z / Archive (2000–2010)',
  'Modern / Contemporary (2011–Present)',
];

const MATERIAL_OPTIONS = [
  '100% Cotton',
  'Denim',
  'Genuine Leather',
  'Faux Leather',
  'Wool / Knit',
  'Silk / Satin',
  'Linen',
  'Polyester / Nylon',
  'Canvas',
  'Metal / Alloy',
  'Rayon / Viscose',
  'Cashmere',
  'Suede',
  'Rubber',
  'Mesh',
  'Acetate',
  'Gold',
  'Sterling Silver',
  'Silver-Plated',
  'Stainless Steel',
  'Brass',
  'Pearl',
  'Gemstone',
  'Solid Wood',
  'Engineered Wood',
  'Rattan / Wicker',
  'Upholstery Fabric',
  'Ceramic',
  'Porcelain',
  'Stone',
  'Plastic',
  'Aluminum',
  'Others',
];

const CATEGORY_MATERIAL_OPTIONS: Record<string, string[]> = {
  Apparel: [
    '100% Cotton', 'Denim', 'Genuine Leather', 'Faux Leather', 'Wool / Knit',
    'Silk / Satin', 'Linen', 'Polyester / Nylon', 'Rayon / Viscose', 'Cashmere',
  ],
  Footwear: [
    'Genuine Leather', 'Faux Leather', 'Suede', 'Canvas', 'Rubber', 'Mesh',
    'Polyester / Nylon', 'Denim',
  ],
  Accessories: [
    'Genuine Leather', 'Faux Leather', 'Canvas', '100% Cotton', 'Denim',
    'Polyester / Nylon', 'Metal / Alloy', 'Acetate', 'Silk / Satin',
  ],
  Jewelry: [
    'Gold', 'Sterling Silver', 'Silver-Plated', 'Stainless Steel', 'Metal / Alloy',
    'Brass', 'Pearl', 'Gemstone',
  ],
  Furniture: [
    'Solid Wood', 'Engineered Wood', 'Rattan / Wicker', 'Metal / Alloy',
    'Upholstery Fabric', 'Genuine Leather', 'Faux Leather', 'Glass',
  ],
  'Home Decor': [
    'Ceramic', 'Porcelain', 'Glass', 'Solid Wood', 'Metal / Alloy',
    'Rattan / Wicker', 'Stone', 'Cotton', 'Linen',
  ],
  Electronics: [
    'Plastic', 'Aluminum', 'Stainless Steel', 'Glass', 'Metal / Alloy',
  ],
};

function getMaterialOptions(category: string): string[] {
  return category
    ? [...(CATEGORY_MATERIAL_OPTIONS[category] || []), 'Others']
    : MATERIAL_OPTIONS;
}

const DEFECT_OPTIONS = [
  'None (Mint / No Visible Defects)',
  'Minor Fading / Natural Wash',
  'Small Pinhole / Micro-Tear',
  'Light Staining / Discoloration',
  'Missing Button / Hardware',
  'Zipper / Seam Wear',
  'Distressed / Visible Repair',
  'Others',
];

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

  const [listingTitle, setListingTitle] = useState('');
  const [listingDesc, setListingDesc] = useState('');
  const [listingPrice, setListingPrice] = useState('');
  const [listingEra, setListingEra] = useState('');
  const [listingCategory, setListingCategory] = useState('');
  const [listingCondition, setListingCondition] = useState('');
  const [defectDisclosure, setDefectDisclosure] = useState('');
  const [customDefectDisclosure, setCustomDefectDisclosure] = useState('');
  const [photoAttested, setPhotoAttested] = useState(false);
  const [listingMaterial, setListingMaterial] = useState('');
  const [customMaterial, setCustomMaterial] = useState('');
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
  const [provenanceUrl, setProvenanceUrl] = useState('');
  const [provenanceName, setProvenanceName] = useState('');
  const [provenanceUploading, setProvenanceUploading] = useState(false);
  const [provenanceError, setProvenanceError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [visionStatus, setVisionStatus] = useState<'idle' | 'scanning' | 'matched' | 'no-match'>('idle');
  const [visionSuggestedTitle, setVisionSuggestedTitle] = useState<string | null>(null);
  const [visionAlternatives, setVisionAlternatives] = useState<string[]>([]);
  const [matchedPagesCount, setMatchedPagesCount] = useState<number | null>(null);
  const [frontPhotoVerified, setFrontPhotoVerified] = useState(false);
  const [prohibitedError, setProhibitedError] = useState<{
    category: ProhibitedCategory | null;
    reason: string;
  } | null>(null);
  const [frontPhotoVerificationError, setFrontPhotoVerificationError] = useState<string | null>(null);
  const [blockedPhotoCleanupError, setBlockedPhotoCleanupError] = useState<string | null>(null);
  const [blockedPhotoCleanupLoading, setBlockedPhotoCleanupLoading] = useState(false);
  const [eraVisionSuggested, setEraVisionSuggested] = useState(false);
  const [materialVisionSuggested, setMaterialVisionSuggested] = useState(false);
  const [titleLensSuggested, setTitleLensSuggested] = useState(false);
  const [frontPhotoAvailableForScan, setFrontPhotoAvailableForScan] = useState(false);
  const titleValueRef = useRef('');
  const descriptionValueRef = useRef('');
  const titleManuallyEditedRef = useRef(false);
  const descriptionManuallyEditedRef = useRef(false);
  const eraManuallyEditedRef = useRef(false);
  const materialManuallyEditedRef = useRef(false);
  const titleAutoSuggestedRef = useRef(false);
  const descriptionAutoSuggestedRef = useRef(false);
  const frontPhotoFileRef = useRef<File | null>(null);
  const frontPhotoStoragePathRef = useRef<string | null>(null);
  const blockedPhotoPathRef = useRef<string | null>(null);
  const visionRequestIdRef = useRef(0);
  useEffect(() => {
    let cancelled = false;

    async function loadStore() {
      if (!user) {
        setStoreLoading(false);
        return;
      }
      const { data, error: storeError } = await supabase
        .from('boutiques')
        .select('id, name')
        .eq('seller_id', user.id)
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();

      if (cancelled) return;
      if (storeError) {
        setError(storeError.message);
      } else if (data) {
        setStore(data as Pick<Boutique, 'id' | 'name'>);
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
      setProvenanceUrl('');
      setProvenanceName('');
      setProvenanceError(null);
      frontPhotoFileRef.current = null;
      frontPhotoStoragePathRef.current = null;
      visionRequestIdRef.current += 1;
      setFrontPhotoAvailableForScan(false);
      setFrontPhotoVerified(false);
      setProhibitedError(null);
      setFrontPhotoVerificationError(null);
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
        titleValueRef.current = listing.title;
        descriptionValueRef.current = listing.description || '';
        titleManuallyEditedRef.current = true;
        descriptionManuallyEditedRef.current = true;
        eraManuallyEditedRef.current = Boolean(listing.era);
        materialManuallyEditedRef.current = Boolean(listing.material);
        titleAutoSuggestedRef.current = false;
        descriptionAutoSuggestedRef.current = false;
        frontPhotoFileRef.current = null;
        frontPhotoStoragePathRef.current = null;
        setFrontPhotoAvailableForScan(false);
        setFrontPhotoVerified(false);
        setProhibitedError(null);
        setFrontPhotoVerificationError(null);
        setTitleLensSuggested(false);
        setVisionSuggestedTitle(null);
        setVisionAlternatives([]);
        setVisionStatus('idle');
        const metadata = listing.image_metadata || [];
        const hasCompleteImageMetadata = metadata.length > 0
          && (listing.images || []).every((url) => metadata.some((image) => image.url === url));
        setEditingListing(listing);
        setListingTitle(listing.title);
        setListingDesc(listing.description || '');
        setListingPrice(String(listing.price));
        setProvenanceUrl(listing.provenance_url || '');
        setProvenanceName(listing.provenance_url ? 'Existing provenance / authenticity proof' : '');
        setProvenanceError(null);
        setListingEra(ERA_OPTIONS.includes(listing.era || '') ? listing.era || '' : '');
        setEraVisionSuggested(false);
        setListingCategory(listing.category || '');
        setListingCondition(listing.condition_grade || '');
        const existingDefect = listing.defect_disclosure || '';
        const defectOption = !existingDefect
          ? ''
          : DEFECT_OPTIONS.includes(existingDefect)
          ? existingDefect
          : existingDefect.toLowerCase().includes('no known defects')
            ? DEFECT_OPTIONS[0]
            : 'Others';
        setDefectDisclosure(defectOption);
        setCustomDefectDisclosure(defectOption === 'Others' ? existingDefect : '');
        setPhotoAttested(!!listing.seller_photo_attested_at);
        const existingMaterial = listing.material || '';
        const materialOption = !existingMaterial
          ? ''
          : getMaterialOptions(listing.category || '').includes(existingMaterial)
            ? existingMaterial
            : 'Others';
        setListingMaterial(materialOption);
        setMaterialVisionSuggested(false);
        setCustomMaterial(materialOption === 'Others' ? existingMaterial : '');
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

  async function removeBlockedPhotoFromStorage() {
    const path = blockedPhotoPathRef.current;
    if (!path) return;

    setBlockedPhotoCleanupLoading(true);
    try {
      const { error: removeError } = await supabase.storage
        .from('listing-images')
        .remove([path]);
      if (removeError) throw new Error(removeError.message);
      blockedPhotoPathRef.current = null;
      setBlockedPhotoCleanupError(null);
    } catch (removeError) {
      setBlockedPhotoCleanupError(
        removeError instanceof Error
          ? `Could not remove the blocked photo from public storage: ${removeError.message}`
          : 'Could not remove the blocked photo from public storage. Retry cleanup before publishing.',
      );
    } finally {
      setBlockedPhotoCleanupLoading(false);
    }
  }

  async function scanFrontPhoto(file: File, allowOverwriteManuallyEdited = false) {
    const requestId = visionRequestIdRef.current + 1;
    visionRequestIdRef.current = requestId;
    setVisionStatus('scanning');
    setVisionSuggestedTitle(null);
    setVisionAlternatives([]);
    setMatchedPagesCount(null);
    setFrontPhotoVerified(false);
    setFrontPhotoVerificationError(null);

    try {
      const imageBase64 = await compressVisionImage(file);
      if (requestId !== visionRequestIdRef.current) return;

      const { data, error: visionError } = await supabase.functions.invoke<ProductVisionSuggestions>(
        'identify-product-vision',
        { body: { imageBase64 } },
      );
      if (visionError) {
        throw new Error(await getFunctionErrorMessage(visionError));
      }
      if (!data) {
        throw new Error('Image identification returned no result.');
      }
      if (requestId !== visionRequestIdRef.current) return;

      if (data.isProhibited === true) {
        setImages((current) => current.filter((image) => image.angle !== 'front'));
        frontPhotoFileRef.current = null;
        setFrontPhotoAvailableForScan(false);
        blockedPhotoPathRef.current = frontPhotoStoragePathRef.current;
        frontPhotoStoragePathRef.current = null;
        if (titleAutoSuggestedRef.current && !titleManuallyEditedRef.current) {
          titleValueRef.current = '';
          titleAutoSuggestedRef.current = false;
          setListingTitle('');
          setTitleLensSuggested(false);
        }
        if (descriptionAutoSuggestedRef.current && !descriptionManuallyEditedRef.current) {
          descriptionValueRef.current = '';
          descriptionAutoSuggestedRef.current = false;
          setListingDesc('');
        }
        if (eraVisionSuggested && !eraManuallyEditedRef.current) {
          setListingEra('');
          setEraVisionSuggested(false);
        }
        if (materialVisionSuggested && !materialManuallyEditedRef.current) {
          setListingMaterial('');
          setCustomMaterial('');
          setMaterialVisionSuggested(false);
        }
        setProhibitedError({
          category: PROHIBITED_CATEGORY_LABELS.find((category) => category === data.prohibitedCategory) || null,
          reason: typeof data.prohibitedReason === 'string' && data.prohibitedReason.trim()
            ? data.prohibitedReason.trim().slice(0, 240)
            : 'This image appears to contain a prohibited item.',
        });
        setVisionStatus('no-match');
        setVisionSuggestedTitle(null);
        setVisionAlternatives([]);
        setMatchedPagesCount(null);
        await removeBlockedPhotoFromStorage();
        return;
      }
      if (data.isProhibited !== false || data.moderationChecked !== true) {
        throw new Error('Photo safety checks did not run. Confirm the Edge Function is deployed and a provider key is configured, then retry.');
      }

      setProhibitedError(null);
      setFrontPhotoVerified(true);
      const suggestedTitle = typeof data.suggestedTitle === 'string' ? data.suggestedTitle.trim() : '';
      const suggestedDescription = typeof data.suggestedDescription === 'string'
        ? data.suggestedDescription.trim()
        : '';
      const suggestedEra = typeof data.suggestedEra === 'string' && ERA_OPTIONS.includes(data.suggestedEra)
        ? data.suggestedEra
        : '';
      const suggestedMaterial = typeof data.suggestedMaterial === 'string'
        && MATERIAL_OPTIONS.includes(data.suggestedMaterial)
        && data.suggestedMaterial !== 'Others'
        ? data.suggestedMaterial
        : '';
      const alternatives = Array.isArray(data.alternativeTitles)
        ? data.alternativeTitles.filter((title): title is string => typeof title === 'string' && Boolean(title.trim()))
        : [];
      setVisionSuggestedTitle(suggestedTitle || null);
      setVisionAlternatives(alternatives.slice(0, 4));
      setMatchedPagesCount(
        typeof data.matchedPagesCount === 'number' && Number.isFinite(data.matchedPagesCount)
          ? Math.max(0, data.matchedPagesCount)
          : null,
      );

      if (suggestedEra && !eraManuallyEditedRef.current) {
        setListingEra(suggestedEra);
        setEraVisionSuggested(true);
      }
      if (suggestedMaterial && !materialManuallyEditedRef.current) {
        setListingMaterial(suggestedMaterial);
        setCustomMaterial('');
        setMaterialVisionSuggested(true);
      }

      if (!suggestedTitle) {
        setVisionStatus('no-match');
        return;
      }

      if (allowOverwriteManuallyEdited
        || !titleValueRef.current.trim()
        || (!titleManuallyEditedRef.current && titleAutoSuggestedRef.current)) {
        titleValueRef.current = suggestedTitle;
        titleManuallyEditedRef.current = false;
        titleAutoSuggestedRef.current = true;
        setListingTitle(suggestedTitle);
        setTitleLensSuggested(true);
      }
      if (suggestedDescription && (allowOverwriteManuallyEdited
        || !descriptionValueRef.current.trim()
        || (!descriptionManuallyEditedRef.current && descriptionAutoSuggestedRef.current))) {
        descriptionValueRef.current = suggestedDescription;
        descriptionManuallyEditedRef.current = false;
        descriptionAutoSuggestedRef.current = true;
        setListingDesc(suggestedDescription);
      }
      setVisionStatus('matched');
    } catch (scanError) {
      if (requestId === visionRequestIdRef.current) {
        setVisionAlternatives([]);
        setMatchedPagesCount(null);
        setFrontPhotoVerified(false);
        setFrontPhotoVerificationError(
          scanError instanceof Error
            ? scanError.message
            : 'Could not verify the Front photo. Re-scan it before publishing.',
        );
        setVisionStatus('no-match');
      }
    }
  }

  function handleTitleChange(value: string) {
    titleValueRef.current = value;
    titleManuallyEditedRef.current = true;
    titleAutoSuggestedRef.current = false;
    setTitleLensSuggested(false);
    setListingTitle(value);
  }

  function handleDescriptionChange(value: string) {
    descriptionValueRef.current = value;
    descriptionManuallyEditedRef.current = true;
    descriptionAutoSuggestedRef.current = false;
    setListingDesc(value);
  }

  function chooseAlternativeTitle(value: string) {
    titleValueRef.current = value;
    titleManuallyEditedRef.current = true;
    titleAutoSuggestedRef.current = false;
    setTitleLensSuggested(true);
    setListingTitle(value);
  }

  async function handleImageUpload(files: FileList, angle: ImageAngle) {
    if (blockedPhotoPathRef.current) {
      setUploadError('Retry blocked-photo cleanup before uploading another image.');
      return;
    }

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
      if (angle === 'front') {
        frontPhotoFileRef.current = file;
        frontPhotoStoragePathRef.current = filePath;
        setFrontPhotoAvailableForScan(true);
        void scanFrontPhoto(file);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload image');
    } finally {
      setUploading(false);
    }
  }

  async function handleProvenanceUpload(files: FileList) {
    const file = files[0];
    if (!file) return;

    setProvenanceError(null);
    if (file.size > 10 * 1024 * 1024) {
      setProvenanceError('Provenance proof must be under 10MB.');
      return;
    }
    if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setProvenanceError('Choose a PDF, JPG, PNG, or WebP proof.');
      return;
    }
    if (!user) {
      setProvenanceError('Sign in to upload provenance proof.');
      return;
    }

    setProvenanceUploading(true);
    try {
      const extension = file.name.split('.').pop()?.toLowerCase() || 'pdf';
      const safeExtension = ['pdf', 'jpg', 'jpeg', 'png', 'webp'].includes(extension) ? extension : 'pdf';
      const filePath = `${user.id}/provenance/${crypto.randomUUID()}.${safeExtension}`;
      const { error: storageError } = await supabase.storage
        .from('listing-images')
        .upload(filePath, file, { contentType: file.type, upsert: false });
      if (storageError) throw storageError;
      const { data: { publicUrl } } = supabase.storage
        .from('listing-images')
        .getPublicUrl(filePath);
      setProvenanceUrl(publicUrl);
      setProvenanceName(file.name);
    } catch (err) {
      setProvenanceError(err instanceof Error ? err.message : 'Failed to upload provenance proof.');
    } finally {
      setProvenanceUploading(false);
    }
  }

  function removeImage(angle: ImageAngle) {
    setImages((prev) => prev.filter((img) => img.angle !== angle));
    if (angle === 'front') {
      frontPhotoFileRef.current = null;
      setFrontPhotoAvailableForScan(false);
      setFrontPhotoVerified(false);
      setProhibitedError(null);
      setFrontPhotoVerificationError(null);
      visionRequestIdRef.current += 1;
      setVisionStatus('idle');
      setVisionSuggestedTitle(null);
      setVisionAlternatives([]);
      setMatchedPagesCount(null);
    }
  }

  function updateCaption(angle: ImageAngle, caption: string) {
    setImages((prev) => prev.map((img) => (img.angle === angle ? { ...img, caption } : img)));
  }

  const requiredAngles = ANGLE_OPTIONS.filter((a) => a.required);
  const hasAllRequired = requiredAngles.every((req) => images.some((img) => img.angle === req.value));
  const isEditingListing = Boolean(listingId && editingListing);
  const provenanceRecommended = Number(listingPrice) >= 5000;
  const materialOptions = getMaterialOptions(listingCategory);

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

  async function handleCreateListing(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    setError(null);

    if (blockedPhotoPathRef.current) {
      setError(blockedPhotoCleanupError || 'Remove the blocked photo from storage before publishing.');
      setSubmitting(false);
      return;
    }
    if (!isEditingListing && !hasAllRequired) {
      setError('Please upload the required Front and Back photos.');
      setSubmitting(false);
      return;
    }
    if (isEditingListing && canEditImageMetadata && !images.some((image) => image.angle === 'front')) {
      setError('Keep a Front product photo.');
      setSubmitting(false);
      return;
    }
    if ((!isEditingListing || frontPhotoAvailableForScan) && !frontPhotoVerified) {
      setError(frontPhotoVerificationError
        || 'The Front photo must pass the automated safety check before you can publish.');
      setSubmitting(false);
      return;
    }
    if (!listingEra) {
      setError('Choose a product era.');
      setSubmitting(false);
      return;
    }
    if (!listingMaterial) {
      setError('Choose a product material.');
      setSubmitting(false);
      return;
    }
    if (listingMaterial === 'Others' && !customMaterial.trim()) {
      setError('Specify the product material.');
      setSubmitting(false);
      return;
    }
    if (!defectDisclosure) {
      setError('Choose a defect disclosure.');
      setSubmitting(false);
      return;
    }
    if (defectDisclosure === 'Others' && !customDefectDisclosure.trim()) {
      setError('Describe the defect.');
      setSubmitting(false);
      return;
    }
    const materialValue = listingMaterial === 'Others' ? customMaterial.trim() : listingMaterial;
    const defectValue = defectDisclosure === 'Others' ? customDefectDisclosure.trim() : defectDisclosure;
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
    if (defectValue.length < 5 || defectValue.length > 2000) {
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
      era: listingEra,
      category: listingCategory || null,
      condition_grade: listingCondition || null,
      defect_disclosure: defectValue,
      seller_photo_attested_at: new Date().toISOString(),
      provenance_url: provenanceUrl || null,
      material: materialValue,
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
          status: 'active',
          moderation_status: 'approved',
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

    frontPhotoStoragePathRef.current = null;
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
          {isEditingListing ? 'Product Changes Saved' : 'Product Added!'}
        </h1>
        <p className="text-sm text-ink-500 mb-6">
          {isEditingListing
            ? 'Your changes were saved. Listings remain subject to marketplace rules and user reports.'
            : 'Your item is live in your boutique. Buyers can report listings that violate marketplace rules.'}
        </p>
        <div className="flex gap-3 justify-center">
          <button onClick={() => navigate({ name: 'dashboard' })} className="btn-primary">Go to Dashboard</button>
          {!isEditingListing && <button
            onClick={() => {
              setSuccess(false);
              titleValueRef.current = '';
              descriptionValueRef.current = '';
              titleManuallyEditedRef.current = false;
              descriptionManuallyEditedRef.current = false;
              eraManuallyEditedRef.current = false;
              materialManuallyEditedRef.current = false;
              titleAutoSuggestedRef.current = false;
              descriptionAutoSuggestedRef.current = false;
              frontPhotoFileRef.current = null;
              frontPhotoStoragePathRef.current = null;
              visionRequestIdRef.current += 1;
              setFrontPhotoVerified(false);
              setProhibitedError(null);
              setFrontPhotoVerificationError(null);
              setVisionStatus('idle');
              setVisionSuggestedTitle(null);
              setVisionAlternatives([]);
              setMatchedPagesCount(null);
              setEraVisionSuggested(false);
              setMaterialVisionSuggested(false);
              setTitleLensSuggested(false);
              setFrontPhotoAvailableForScan(false);
              setListingTitle('');
              setListingDesc('');
              setListingPrice('');
              setListingEra('');
              setEraVisionSuggested(false);
              setListingCategory('');
              setListingCondition('');
              setDefectDisclosure('');
              setCustomDefectDisclosure('');
              setPhotoAttested(false);
              setListingMaterial('');
              setMaterialVisionSuggested(false);
              setCustomMaterial('');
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
              <BoutiqueOperatingHoursFields
                hours={boutiqueOperatingHours}
                onChange={setBoutiqueOperatingHours}
              />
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
          <div className="mb-5">
            <h2 className="font-serif text-xl font-bold text-ink-900 mb-1">
              {isEditingListing ? 'Edit Product Listing' : 'Add a Product'}
            </h2>
            <p className="text-sm text-ink-500">
              {isEditingListing
                ? `Update the details for ${editingListing?.title || 'this product'}. Changes are saved without a pending approval step.`
                : `${store ? `Adding a product to ${store.name}.` : 'Upload a product for your new storefront.'} Each product gets its own listing in your store.`}
            </p>
          </div>

          {prohibitedError && (
            <div role="alert" className="mb-4 flex gap-3 rounded-xl border-2 border-terracotta-300 bg-terracotta-50 p-4 text-terracotta-900">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-terracotta-700" />
              <div>
                <h3 className="text-sm font-bold">
                  Listing blocked ({prohibitedError.category || 'Prohibited Item'})
                </h3>
                <p className="mt-1 text-sm">{prohibitedError.reason}</p>
                <p className="mt-1 text-xs">
                  The photo was removed from this listing. Upload a compliant Front photo; publishing stays blocked until it passes the automated check.
                </p>
              </div>
            </div>
          )}
          {frontPhotoVerificationError && (
            <p role="alert" className="mb-4 rounded-lg border border-terracotta-200 bg-terracotta-50 p-3 text-xs text-terracotta-800">
              Could not verify the Front photo: {frontPhotoVerificationError} Use Re-scan Photo to try again.
            </p>
          )}
          {blockedPhotoCleanupError && (
            <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-terracotta-300 bg-terracotta-50 p-3 text-xs text-terracotta-800">
              <span>{blockedPhotoCleanupError} Publishing is blocked until cleanup succeeds.</span>
              <button
                type="button"
                onClick={() => void removeBlockedPhotoFromStorage()}
                disabled={blockedPhotoCleanupLoading}
                className="btn-secondary px-3 py-1.5 text-xs"
              >
                {blockedPhotoCleanupLoading ? 'Removing…' : 'Retry cleanup'}
              </button>
            </div>
          )}

          <form onSubmit={handleCreateListing} className="space-y-4">
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block" htmlFor="listing-title">Item Title *</label>
              <input id="listing-title" type="text" value={listingTitle} onChange={(e) => handleTitleChange(e.target.value)} className="input-field" placeholder="e.g. Psychedelic Silk Caftan 1969" required />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                {titleLensSuggested
                  ? <span className="rounded-full bg-sage-50 px-2 py-1 text-[10px] font-medium text-sage-700">Auto-suggested via Lens • Editable</span>
                  : <span />}
                {frontPhotoAvailableForScan && (
                  <button
                    type="button"
                    onClick={() => {
                      const frontPhoto = frontPhotoFileRef.current;
                      if (frontPhoto) void scanFrontPhoto(frontPhoto, true);
                    }}
                    disabled={visionStatus === 'scanning'}
                    className="text-[11px] font-medium text-ink-600 underline disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {visionStatus === 'scanning' ? 'Scanning…' : 'Re-scan Photo'}
                  </button>
                )}
              </div>
              {visionStatus === 'scanning' && (
                <p role="status" className="mt-2 text-xs text-ink-500">
                  Checking the Front photo for prohibited content and identifying the item…
                </p>
              )}
              {visionStatus === 'no-match' && !prohibitedError && !frontPhotoVerificationError && (
                <p className="mt-2 text-xs text-ink-400">No exact web match found — enter title manually</p>
              )}
              {frontPhotoAvailableForScan && frontPhotoVerified && (
                <p role="status" className="mt-2 text-xs font-medium text-sage-700">
                  Front photo passed the automated content check.
                </p>
              )}
              {visionStatus === 'matched' && matchedPagesCount !== null && matchedPagesCount > 0 && (
                <p className="mt-2 text-xs text-ink-400">Similar items found on {matchedPagesCount} web page{matchedPagesCount === 1 ? '' : 's'}.</p>
              )}
              {(visionAlternatives.length > 0 || (visionSuggestedTitle && listingTitle !== visionSuggestedTitle)) && (
                <div className="mt-3 flex flex-wrap gap-2" aria-label="Alternative web match suggestions">
                  {visionSuggestedTitle && listingTitle !== visionSuggestedTitle && (
                    <button
                      type="button"
                      onClick={() => chooseAlternativeTitle(visionSuggestedTitle)}
                      className="rounded-full border border-sage-300 bg-sage-50 px-2.5 py-1 text-[10px] font-medium text-sage-700 hover:bg-sage-100"
                    >
                      Use suggestion: {visionSuggestedTitle}
                    </button>
                  )}
                  {visionAlternatives.map((title) => (
                    <button
                      key={title}
                      type="button"
                      onClick={() => chooseAlternativeTitle(title)}
                      className="rounded-full border border-ink-200 px-2.5 py-1 text-[10px] text-ink-600 hover:border-sage-400 hover:bg-sage-50"
                    >
                      {title}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block" htmlFor="listing-description">Description *</label>
              <textarea id="listing-description" value={listingDesc} onChange={(e) => handleDescriptionChange(e.target.value)} className="input-field min-h-[100px] resize-none" placeholder="Describe the item, its condition, provenance, and any notable details..." required />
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
                  {hasAllRequired ? 'Required Front and Back photos covered' : 'Front and Back photos required'}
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
              {prohibitedError && (
                <p className="text-xs font-medium text-terracotta-700">
                  Upload another Front photo after reviewing the warning above.
                </p>
              )}
              <p className="text-[10px] text-ink-400">
                Images are auto-resized to max 1200x1600px and uploaded to your store. Front and Back photos are required. Add a Flaw/Damage photo only if there is damage to show.
              </p>
            </div>
            )}
            <div className={cn(
              'rounded-xl border p-4',
              provenanceRecommended ? 'border-sage-300 bg-sage-50' : 'border-ink-200 bg-white',
            )}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <label className="flex items-center gap-1.5 text-xs font-medium text-ink-700">
                    <Shield className="h-3.5 w-3.5" />
                    Provenance / Authenticity Proof
                    <span className="font-normal text-ink-400">(Optional)</span>
                  </label>
                  <p className="mt-1 text-[10px] text-ink-500">
                    Add receipts, certificates, appraisals, or ownership records. This does not replace the item photo requirements.
                  </p>
                </div>
                {provenanceRecommended && (
                  <span className="shrink-0 rounded-full border border-sage-300 bg-white px-2 py-1 text-[10px] font-semibold text-sage-700">
                    Recommended for ₱5,000+
                  </span>
                )}
              </div>

              {provenanceUrl ? (
                <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-sage-200 bg-white p-3">
                  <a
                    href={provenanceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-w-0 items-center gap-2 text-xs font-medium text-ink-700 hover:text-sage-700"
                  >
                    <FileText className="h-4 w-4 shrink-0 text-sage-600" />
                    <span className="truncate">{provenanceName || 'View provenance proof'}</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setProvenanceUrl('');
                      setProvenanceName('');
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-ink-700"
                    aria-label="Remove provenance proof"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <FileDropzone
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  onFilesSelected={(selectedFiles) => void handleProvenanceUpload(selectedFiles)}
                  disabled={provenanceUploading}
                  className="mt-3 flex min-h-20 cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-ink-200 bg-white px-3 text-center text-xs text-ink-500"
                  draggingClassName="rounded-lg border-sage-400 bg-sage-50"
                >
                  {provenanceUploading ? (
                    <><Loader2 className="h-4 w-4 animate-spin" /> Uploading proof…</>
                  ) : (
                    <><Upload className="h-4 w-4" /> Drop or browse for PDF or image</>
                  )}
                </FileDropzone>
              )}
              {provenanceError && (
                <p className="mt-2 flex items-center gap-1 text-xs text-terracotta-600">
                  <AlertTriangle className="h-3 w-3" /> {provenanceError}
                </p>
              )}
            </div>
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
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Era *</label>
                <select
                  value={listingEra}
                  onChange={(event) => {
                    eraManuallyEditedRef.current = true;
                    setEraVisionSuggested(false);
                    setListingEra(event.target.value);
                  }}
                  className="input-field"
                  required
                >
                  <option value="">Select era...</option>
                  {ERA_OPTIONS.map((era) => <option key={era} value={era}>{era}</option>)}
                </select>
                {eraVisionSuggested && (
                  <p className="mt-1 text-[11px] text-ink-500">Suggested from the product photo; review or change it.</p>
                )}
              </div>
              <div>
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Category *</label>
                <select
                  value={listingCategory}
                  onChange={(event) => {
                    const category = event.target.value;
                    setListingCategory(category);
                    if (listingMaterial && listingMaterial !== 'Others'
                      && !getMaterialOptions(category).includes(listingMaterial)) {
                      setListingMaterial('');
                      setCustomMaterial('');
                      setMaterialVisionSuggested(false);
                    }
                  }}
                  className="input-field"
                  required
                >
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
                <label className="text-xs font-medium text-ink-700 mb-1.5 block">Material *</label>
                <select
                  value={listingMaterial}
                  onChange={(event) => {
                    materialManuallyEditedRef.current = true;
                    setMaterialVisionSuggested(false);
                    setListingMaterial(event.target.value);
                    if (event.target.value !== 'Others') setCustomMaterial('');
                  }}
                  className="input-field"
                  required
                >
                  <option value="">Select material...</option>
                  {materialOptions.map((material) => <option key={material} value={material}>{material}</option>)}
                </select>
                {listingCategory && (
                  <p className="mt-1 text-[10px] text-ink-400">
                    Common materials for {listingCategory}; choose Others if it is not listed.
                  </p>
                )}
                {materialVisionSuggested && (
                  <p className="mt-1 text-[11px] text-ink-500">Suggested from the product photo; review or change it.</p>
                )}
                {listingMaterial === 'Others' && (
                  <input
                    type="text"
                    value={customMaterial}
                    onChange={(event) => setCustomMaterial(event.target.value)}
                    className="input-field mt-2"
                    placeholder="Please specify material..."
                    maxLength={120}
                    required
                  />
                )}
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-ink-700 mb-1.5 block">Defect disclosure *</label>
              <select
                value={defectDisclosure}
                onChange={(event) => {
                  setDefectDisclosure(event.target.value);
                  if (event.target.value !== 'Others') setCustomDefectDisclosure('');
                }}
                className="input-field"
                required
              >
                <option value="">Select defect disclosure...</option>
                {DEFECT_OPTIONS.map((defect) => <option key={defect} value={defect}>{defect}</option>)}
              </select>
              {defectDisclosure === 'Others' && (
                <textarea
                  value={customDefectDisclosure}
                  onChange={(event) => setCustomDefectDisclosure(event.target.value)}
                  maxLength={2000}
                  minLength={5}
                  required
                  className="input-field mt-2 min-h-[72px] resize-y"
                  placeholder="Please describe the defect..."
                />
              )}
              <p className="mt-1 text-[10px] text-ink-400">
                This disclosure must match the flaw/damage photo.
              </p>
            </div>

            {error && <p className="text-sm text-terracotta-600">{error}</p>}

            <div className="flex gap-3">
              {isEditingListing && (
                <button type="button" onClick={() => navigate({ name: 'dashboard' })} className="btn-secondary flex-1 py-3">
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={submitting
                  || uploading
                  || provenanceUploading
                  || prohibitedError !== null
                  || blockedPhotoCleanupError !== null
                  || blockedPhotoCleanupLoading
                  || (frontPhotoAvailableForScan && !frontPhotoVerified)}
                className="btn-primary flex-1 py-3"
              >
                {submitting ? (isEditingListing ? 'Saving…' : 'Publishing...') : isEditingListing ? 'Save Changes' : 'Publish Listing'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
