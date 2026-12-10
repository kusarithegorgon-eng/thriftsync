import { useState, useEffect, useRef } from 'react';
import { Shield, Check, ArrowLeft, Leaf, Truck, Tag, X, AlertCircle, MapPin, Package, Navigation, CreditCard } from 'lucide-react';
import { useRouter } from '@/lib/router';
import { useAuth } from '@/lib/auth';
import { useCart } from '@/lib/cart';
import { supabase, type Voucher, type Boutique } from '@/lib/supabase';
import { formatPrice, CEBU_BARANGAYS, isWithinCebu, findNearestBarangay, haversineDistance, cn } from '@/lib/utils';
import { CebuMap } from '@/components/CebuMap';
import {
  PAYMONGO_SESSION_KEY,
  cancelPaymongoCheckout,
  confirmPaymongoCheckout,
  createCashOnDeliveryOrders,
  notifySellerOfOrders,
} from '@/lib/paymongo';
import {
  STRIPE_SESSION_KEY,
  cancelStripeCheckout,
  confirmStripeCheckout,
  createStripeCheckout,
} from '@/lib/stripe';

type DeliveryMode = 'courier' | 'pickup';

export function CheckoutPage() {
  const { navigate } = useRouter();
  const { user } = useAuth();
  const { items, total, clearCart, appliedVoucher, discountAmount, setAppliedVoucher, finalTotal } = useCart();
  const selfOwnedItems = items.filter((item) => Boolean(
    user?.id && item.listing.boutiques?.seller_id === user.id,
  ));
  const [step, setStep] = useState<'shipping' | 'review' | 'complete'>('shipping');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [barangay, setBarangay] = useState('');
  const [city, setCity] = useState('Cebu City');
  const [lat, setLat] = useState<number | null>(null);
  const [lng, setLng] = useState<number | null>(null);
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('courier');
  const [processing, setProcessing] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [pickupBoutiques, setPickupBoutiques] = useState<Boutique[]>([]);
  const [selectedPickupBoutique, setSelectedPickupBoutique] = useState<string | null>(null);
  const [paymentMode, setPaymentMode] = useState<'stripe' | 'cash_on_delivery'>('stripe');
  const [sellerEmailNotice, setSellerEmailNotice] = useState<string | null>(null);
  const paymongoReturnHandled = useRef(false);

  const hasAuctionItems = items.some((i) => i.listing.listing_type === 'auction');
  const boutiqueIds = items.map((i) => i.listing.boutique_id).filter(Boolean) as string[];
  const categories = items.map((i) => i.listing.category).filter(Boolean) as string[];

  useEffect(() => {
    async function loadPickupBoutiques() {
      if (boutiqueIds.length === 0) return;
      const { data } = await supabase
        .from('boutiques')
        .select('*')
        .in('id', boutiqueIds)
        .eq('pickup_available', true)
        .not('lat', 'is', null)
        .not('lng', 'is', null);
      setPickupBoutiques((data as Boutique[]) || []);
    }
    loadPickupBoutiques();
  }, [boutiqueIds.length]);

  const barangays = CEBU_BARANGAYS.filter((b) => b.city === city);
  const selectedPickup = pickupBoutiques.find((b) => b.id === selectedPickupBoutique);
  useEffect(() => {
    if (paymongoReturnHandled.current) return;
    const query = new URLSearchParams(window.location.hash.split('?')[1] || '');
    const stripeStatus = query.get('stripe');
    if (stripeStatus === 'cancel') {
      paymongoReturnHandled.current = true;
      const stored = sessionStorage.getItem(STRIPE_SESSION_KEY);
      let sessionId = '';
      try {
        sessionId = stored ? JSON.parse(stored).checkout_session_id : '';
      } catch {
        sessionId = '';
      }
      void (async () => {
        try {
          if (!sessionId) {
            setCheckoutError('Could not verify the cancelled Stripe session. Its reservation will be released automatically after the payment window.');
          } else {
            const result = await cancelStripeCheckout(sessionId);
            sessionStorage.removeItem(STRIPE_SESSION_KEY);
            if (result.order_already_created) {
              clearCart();
              if (result.order_ids?.length) {
                const notification = await notifySellerOfOrders(result.order_ids);
                setSellerEmailNotice(notification.message || (
                  notification.status === 'sent'
                    ? 'An email order notice was sent to the seller.'
                    : 'The order is visible in the seller dashboard, but seller email is not configured.'
                ));
              }
              setStep('complete');
              return;
            }
            setCheckoutError('Stripe Checkout was cancelled. Your cart is unchanged.');
          }
        } catch (error) {
          setCheckoutError(error instanceof Error
            ? error.message
            : 'Could not verify the Stripe cancellation. The item remains reserved while its payment status is checked.');
        }
        setStep((currentStep) => currentStep === 'complete' ? currentStep : 'review');
      })();
      return;
    }
    if (stripeStatus === 'success') {
      paymongoReturnHandled.current = true;
      const stored = sessionStorage.getItem(STRIPE_SESSION_KEY);
      let sessionId = query.get('session_id') || '';
      try {
        sessionId ||= stored ? JSON.parse(stored).checkout_session_id : '';
      } catch {
        sessionId = '';
      }
      if (!sessionId) {
        setCheckoutError('Payment returned, but the Stripe session is missing. Open My Orders if you were charged.');
        return;
      }
      setProcessing(true);
      setCheckoutError(null);
      setSellerEmailNotice(null);
      void confirmStripeCheckout(sessionId)
        .then(async (result) => {
          sessionStorage.removeItem(STRIPE_SESSION_KEY);
          clearCart();
          if (result.order_ids?.length) {
            const notification = await notifySellerOfOrders(result.order_ids);
            setSellerEmailNotice(notification.message || (
              notification.status === 'sent'
                ? 'An email order notice was sent to the seller.'
                : 'The order is visible in the seller dashboard, but seller email is not configured.'
            ));
          }
          setStep('complete');
        })
        .catch((error: unknown) => {
          setCheckoutError(error instanceof Error ? error.message : 'Unable to confirm Stripe payment.');
          setStep('review');
        })
        .finally(() => setProcessing(false));
      return;
    }
    const paymongoStatus = query.get('paymongo');
    if (paymongoStatus === 'cancel') {
      paymongoReturnHandled.current = true;
      const stored = sessionStorage.getItem(PAYMONGO_SESSION_KEY);
      let sessionId = '';
      try {
        sessionId = stored ? JSON.parse(stored).checkout_session_id : '';
      } catch {
        sessionId = '';
      }
      void (async () => {
        try {
          if (!sessionId) {
            setCheckoutError('Could not verify the cancelled PayMongo session. Its reservation will be released automatically after the payment window.');
          } else {
            const result = await cancelPaymongoCheckout(sessionId);
            sessionStorage.removeItem(PAYMONGO_SESSION_KEY);
            if (result.order_already_created) {
              clearCart();
              if (result.order_ids?.length) {
                const notification = await notifySellerOfOrders(result.order_ids);
                setSellerEmailNotice(notification.message || (
                  notification.status === 'sent'
                    ? 'An email order notice was sent to the seller.'
                    : 'The order is visible in the seller dashboard, but seller email is not configured.'
                ));
              }
              setStep('complete');
              return;
            }
            setCheckoutError('PayMongo checkout was cancelled. Your cart is unchanged.');
          }
        } catch (error) {
          setCheckoutError(error instanceof Error
            ? error.message
            : 'Could not verify the PayMongo cancellation. The item remains reserved while its payment status is checked.');
        }
        setStep((currentStep) => currentStep === 'complete' ? currentStep : 'review');
      })();
      return;
    }
    if (paymongoStatus !== 'success') return;
    paymongoReturnHandled.current = true;
    const stored = sessionStorage.getItem(PAYMONGO_SESSION_KEY);
    let sessionId = '';
    try {
      sessionId = stored ? JSON.parse(stored).checkout_session_id : '';
    } catch {
      sessionId = '';
    }
    if (!sessionId) {
      setCheckoutError('Payment returned, but the PayMongo session is missing. Open My Orders if you were charged.');
      return;
    }
    setProcessing(true);
    setCheckoutError(null);
    setSellerEmailNotice(null);
    void confirmPaymongoCheckout(sessionId)
      .then(async (result) => {
        sessionStorage.removeItem(PAYMONGO_SESSION_KEY);
        clearCart();
        if (result.order_ids?.length) {
          const notification = await notifySellerOfOrders(result.order_ids);
          setSellerEmailNotice(notification.message || (
            notification.status === 'sent'
              ? 'An email order notice was sent to the seller.'
              : 'The order is visible in the seller dashboard, but seller email is not configured.'
          ));
        }
        setStep('complete');
      })
      .catch((error: unknown) => {
        setCheckoutError(error instanceof Error ? error.message : 'Unable to confirm PayMongo payment.');
        setStep('review');
      })
      .finally(() => setProcessing(false));
  }, [clearCart]);

  function handleBarangaySelect(selectedName: string) {
    setBarangay(selectedName);
    const b = CEBU_BARANGAYS.find((x) => x.name === selectedName && x.city === city);
    if (b) {
      setLat(b.lat);
      setLng(b.lng);
      setGeoError(null);
    }
  }

  function handleMapClick(clickedLat: number, clickedLng: number) {
    setLat(clickedLat);
    setLng(clickedLng);
    if (isWithinCebu(clickedLat, clickedLng)) {
      const nearest = findNearestBarangay(clickedLat, clickedLng);
      if (nearest) {
        setBarangay(nearest.name);
        setCity(nearest.city);
      }
      setGeoError(null);
    } else {
      setGeoError('Selected location is outside Cebu. Only Cebu addresses are supported.');
    }
  }

  const pickupDistance = selectedPickup && lat && lng && selectedPickup.lat && selectedPickup.lng
    ? haversineDistance(lat, lng, selectedPickup.lat, selectedPickup.lng)
    : null;

  async function handleApplyVoucher(e: React.FormEvent) {
    e.preventDefault();
    if (!voucherCode.trim()) return;
    setVoucherError(null);
    setVoucherLoading(true);

    if (!user) {
      navigate({ name: 'auth' });
      return;
    }

    const { data, error } = await supabase.rpc('validate_voucher', {
      p_code: voucherCode.trim(),
      p_cart_total: total,
      p_has_auction_items: hasAuctionItems,
      p_boutique_ids: boutiqueIds,
      p_categories: categories,
    });

    if (error) {
      setVoucherError('Could not validate code. Please try again.');
      setVoucherLoading(false);
      return;
    }

    const result = data as any;
    if (!result || !result.valid) {
      setVoucherError(result?.message || 'Invalid code');
      setVoucherLoading(false);
      return;
    }

    const { data: voucherData } = await supabase
      .from('vouchers')
      .select('*')
      .eq('code', result.code)
      .maybeSingle();

    if (voucherData) {
      setAppliedVoucher(voucherData as Voucher, Number(result.discount_amount));
    }
    setVoucherCode('');
    setVoucherLoading(false);
  }

  function handleRemoveVoucher() {
    setAppliedVoucher(null, 0);
  }

  const cebuAddressValid = deliveryMode === 'pickup'
    ? !!selectedPickupBoutique
    : !!(name && address && barangay && lat && lng && isWithinCebu(lat, lng));

  async function handlePlaceOrder() {
    if (!user) {
      navigate({ name: 'auth' });
      return;
    }
    setProcessing(true);
    setCheckoutError(null);
    setSellerEmailNotice(null);

    const fullAddress = deliveryMode === 'pickup'
      ? `PICKUP at ${selectedPickup?.name || 'boutique'}, ${selectedPickup?.barangay || ''}, ${selectedPickup?.location || 'Cebu'}`
      : `${name}, ${address}, ${barangay}, ${city}, Cebu, Philippines (${lat?.toFixed(4)}, ${lng?.toFixed(4)})`;

    try {
      const { data: availableListings, error: availabilityError } = await supabase
        .from('listings')
        .select('id, boutique_id, status, moderation_status')
        .in('id', items.map(({ listing }) => listing.id));
      if (availabilityError) {
        throw new Error(`Could not verify product availability: ${availabilityError.message}`);
      }

      const boutiqueIds = [...new Set((availableListings || []).map((listing) => listing.boutique_id))];
      const { data: sellerRows, error: sellerError } = await supabase
        .from('boutiques')
        .select('id, seller_id')
        .in('id', boutiqueIds);
      if (sellerError) {
        throw new Error(`Could not verify listing ownership: ${sellerError.message}`);
      }
      const sellerByBoutique = new Map((sellerRows || []).map((boutique) => [boutique.id, boutique.seller_id]));
      const selfOwnedTitles = items
        .filter(({ listing }) => sellerByBoutique.get(listing.boutique_id) === user.id)
        .map(({ listing }) => listing.title);
      if (selfOwnedTitles.length > 0) {
        throw new Error(`You are the seller of ${selfOwnedTitles.join(', ')}. Self-purchasing is disabled.`);
      }

      const availableListingIds = new Set(
        (availableListings || [])
          .filter((listing) => listing.status === 'active' && listing.moderation_status === 'approved')
          .map((listing) => listing.id),
      );
      const unavailableTitles = items
        .filter(({ listing }) => !availableListingIds.has(listing.id))
        .map(({ listing }) => listing.title);
      if (unavailableTitles.length > 0) {
        throw new Error(
          `${unavailableTitles.join(', ')} ${unavailableTitles.length === 1 ? 'is' : 'are'} no longer available. Return to your cart and remove ${unavailableTitles.length === 1 ? 'it' : 'them'} before placing the order.`,
        );
      }

      const orderItems = items.map(({ listing }) => ({
        listing_id: listing.id,
        amount: Number(listing.price),
        title: listing.title,
      }));

      if (paymentMode === 'cash_on_delivery') {
        const result = await createCashOnDeliveryOrders({
          items: orderItems,
          shipping_address: fullAddress,
          voucher_code: appliedVoucher?.code || null,
          delivery_method: deliveryMode,
        });
        const notification = await notifySellerOfOrders(result.order_ids);
        setSellerEmailNotice(notification.message || (
          notification.status === 'sent'
            ? 'An email order notice was sent to the seller.'
            : 'The order is visible in the seller dashboard, but seller email is not configured.'
        ));
        clearCart();
        setStep('complete');
        return;
      }

      if (finalTotal <= 0) {
        const { data, error } = await supabase.rpc('checkout_fixed_items_with_fulfillment', {
          p_shipping_address: fullAddress,
          p_items: orderItems.map(({ listing_id, amount }) => ({ listing_id, amount })),
          p_voucher_code: appliedVoucher?.code || null,
          p_delivery_method: deliveryMode,
        });
        if (error) {
          if (error.message.includes('One or more cart items are no longer available.')) {
            throw new Error('A product became unavailable while you were checking out. Return to your cart, remove it, and try again.');
          }
          throw new Error(error.message);
        }
        const rpcResult = Array.isArray(data) ? data[0] : data;
        const orderIds = rpcResult?.order_ids || [];
        if (orderIds.length > 0) {
          const notification = await notifySellerOfOrders(orderIds);
          setSellerEmailNotice(notification.message || (
            notification.status === 'sent'
              ? 'An email order notice was sent to the seller.'
              : 'The order is visible in the seller dashboard, but seller email is not configured.'
          ));
        }
        clearCart();
        setStep('complete');
        return;
      }

      const returnBase = `${window.location.origin}${window.location.pathname || '/'}`;
      const { checkout_url, checkout_session_id } = await createStripeCheckout({
        items: orderItems,
        shipping_address: fullAddress,
        voucher_code: appliedVoucher?.code || null,
        delivery_method: deliveryMode,
        success_url: `${returnBase}#/checkout?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${returnBase}#/checkout?stripe=cancel`,
      });
      sessionStorage.setItem(STRIPE_SESSION_KEY, JSON.stringify({ checkout_session_id }));
      window.location.assign(checkout_url);
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : 'Unable to place your order.');
    } finally {
      setProcessing(false);
    }
  }

  if (processing && step !== 'complete' && items.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <p className="text-ink-500">Confirming your payment...</p>
      </div>
    );
  }

  if (items.length === 0 && step !== 'complete') {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <p className="text-ink-500 mb-4">Your cart is empty.</p>
        <button onClick={() => navigate({ name: 'browse' })} className="btn-primary">Browse Collection</button>
      </div>
    );
  }

  if (step === 'complete') {
    return (
      <div className="max-w-2xl mx-auto px-4 py-20 text-center animate-fade-in">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-sage-100 mb-4">
          <Check className="w-8 h-8 text-sage-600" />
        </div>
        <h1 className="font-serif text-2xl font-bold text-ink-900 mb-2">Order Placed Successfully</h1>
        <p className="text-sm text-ink-500 mb-6">
          {paymentMode === 'cash_on_delivery'
            ? 'Your order is placed. Pay the seller or courier directly when you receive your item. No online payment was collected.'
            : deliveryMode === 'pickup'
            ? 'Your online payment was confirmed. Coordinate pickup details with the seller; ThriftSync handles seller payout outside the app.'
            : 'Your online payment was confirmed. Your items will be delivered via local courier within Cebu; ThriftSync handles seller payout outside the app.'}
        </p>
        {sellerEmailNotice && (
          <p role="status" className="text-sm text-ink-600 mb-6">{sellerEmailNotice}</p>
        )}
        <div className="flex gap-3 justify-center">
          <button onClick={() => navigate({ name: 'orders' })} className="btn-primary">View Orders</button>
          <button onClick={() => navigate({ name: 'browse' })} className="btn-secondary">Continue Shopping</button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-fade-in">
      <button onClick={() => navigate({ name: 'cart' })} className="flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900 mb-4 transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to cart
      </button>

      <h1 className="font-serif text-2xl font-bold text-ink-900 mb-6">Checkout</h1>
      {selfOwnedItems.length > 0 && (
        <div className="mb-5 space-y-2 rounded-lg bg-ink-50 p-3 text-xs text-ink-600">
          {selfOwnedItems.map((item) => (
            <p key={item.listing.id} className="flex flex-wrap items-center gap-2">
              <span>You are the seller of this item. Self-purchasing and self-bidding are disabled.</span>
              <button
                type="button"
                onClick={() => navigate({ name: 'sell', listingId: item.listing.id })}
                className="font-medium text-ink-800 underline"
              >
                Edit Listing
              </button>
            </p>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 mb-8">
        <StepDot active={step === 'shipping'} done={step === 'review'} label="Shipping" />
        <div className="flex-1 h-px bg-ink-200" />
        <StepDot active={step === 'review'} done={false} label="Review" />
        <div className="flex-1 h-px bg-ink-200" />
        <StepDot active={false} done={false} label="Complete" />
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          {checkoutError && (
            <div className="mb-4 p-3 bg-terracotta-50 border border-terracotta-200 rounded-lg text-sm text-terracotta-700" role="alert">
              {checkoutError}
            </div>
          )}
          {step === 'shipping' && (
            <div className="card p-6 animate-slide-down">
              <div className="flex items-center gap-2 mb-4 p-2.5 bg-terracotta-50 rounded-lg border border-terracotta-200">
                <MapPin className="w-4 h-4 text-terracotta-600 shrink-0" />
                <p className="text-xs text-terracotta-700">This marketplace is exclusive to Cebu, Philippines. All deliveries and pickups are within Cebu only.</p>
              </div>

              {/* Delivery mode toggle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-5">
                <button
                  onClick={() => setDeliveryMode('courier')}
                  className={cn(
                    'flex items-center gap-2 p-3 rounded-lg border-2 transition-colors text-sm font-medium',
                    deliveryMode === 'courier' ? 'border-ink-900 bg-ink-50 text-ink-900' : 'border-ink-200 text-ink-500 hover:border-ink-300',
                  )}
                >
                  <Truck className="w-4 h-4" /> Local Courier Delivery
                </button>
                <button
                  onClick={() => setDeliveryMode('pickup')}
                  disabled={pickupBoutiques.length === 0}
                  className={cn(
                    'flex items-center gap-2 p-3 rounded-lg border-2 transition-colors text-sm font-medium',
                    deliveryMode === 'pickup' ? 'border-ink-900 bg-ink-50 text-ink-900' : 'border-ink-200 text-ink-500 hover:border-ink-300',
                    pickupBoutiques.length === 0 && 'opacity-50 cursor-not-allowed',
                  )}
                >
                  <Package className="w-4 h-4" /> Local Pickup
                  {pickupBoutiques.length === 0 && <span className="text-[10px] text-ink-400">(none available)</span>}
                </button>
              </div>

              {deliveryMode === 'courier' ? (
                <>
                  <h2 className="text-sm font-medium text-ink-900 mb-4">Delivery Address (Cebu Only)</h2>
                  <div className="space-y-3">
                    <div>
                      <label className="text-xs font-medium text-ink-700 mb-1.5 block">Full Name</label>
                      <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="input-field" placeholder="Your name" required />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-ink-700 mb-1.5 block">Street Address</label>
                      <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} className="input-field" placeholder="House #, Street, Purok" required />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">City / Municipality</label>
                        <select value={city} onChange={(e) => { setCity(e.target.value); setBarangay(''); }} className="input-field">
                          {[...new Set(CEBU_BARANGAYS.map((b) => b.city))].map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-ink-700 mb-1.5 block">Barangay</label>
                        <select value={barangay} onChange={(e) => handleBarangaySelect(e.target.value)} className="input-field" required>
                          <option value="">Select barangay...</option>
                          {barangays.map((b) => (
                            <option key={b.name} value={b.name}>{b.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Interactive Map for drop-off pin */}
                  <div className="mt-4">
                    <label className="text-xs font-medium text-ink-700 mb-1.5 block flex items-center gap-1.5">
                      <Navigation className="w-3.5 h-3.5" /> Drop-off Location (click map to pin)
                    </label>
                    {lat && lng ? (
                      <CebuMap
                        buyerLat={lat}
                        buyerLng={lng}
                        onMapClick={handleMapClick}
                        interactive
                        height="280px"
                      />
                    ) : (
                      <CebuMap
                        onMapClick={handleMapClick}
                        interactive
                        height="280px"
                      />
                    )}
                    {lat && lng && (
                      <p className="text-xs text-sage-600 mt-2 flex items-center gap-1">
                        <Check className="w-3 h-3" /> Pinned at {lat.toFixed(4)}, {lng.toFixed(4)}
                        {isWithinCebu(lat, lng) ? ' — within Cebu' : ' — outside Cebu!'}
                      </p>
                    )}
                    {geoError && (
                      <p className="text-xs text-terracotta-600 flex items-center gap-1 mt-2">
                        <AlertCircle className="w-3 h-3" />{geoError}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <h2 className="text-sm font-medium text-ink-900 mb-4">Select Pickup Location</h2>
                  <div className="space-y-2 mb-4">
                    {pickupBoutiques.map((b) => (
                      <button
                        key={b.id}
                        onClick={() => setSelectedPickupBoutique(b.id)}
                        className={cn(
                          'w-full flex items-center gap-3 p-3 rounded-lg border-2 transition-colors text-left',
                          selectedPickupBoutique === b.id ? 'border-ink-900 bg-ink-50' : 'border-ink-200 hover:border-ink-300',
                        )}
                      >
                        <div className="w-10 h-10 rounded-full bg-sage-500 text-cream flex items-center justify-center text-xs font-bold shrink-0">
                          {b.name.charAt(0)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-ink-900">{b.name}</p>
                          <p className="text-xs text-ink-500">{b.barangay || b.location || 'Cebu'}</p>
                        </div>
                        {selectedPickupBoutique === b.id && <Check className="w-4 h-4 text-sage-600" />}
                      </button>
                    ))}
                  </div>

                  {selectedPickup && selectedPickup.lat && selectedPickup.lng && (
                    <div>
                      <label className="text-xs font-medium text-ink-700 mb-1.5 block flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5" /> Pickup Location Map
                      </label>
                      <CebuMap
                        pickupLat={selectedPickup.lat}
                        pickupLng={selectedPickup.lng}
                        pickupLabel={selectedPickup.name}
                        buyerLat={lat}
                        buyerLng={lng}
                        onMapClick={handleMapClick}
                        interactive
                        showDistance
                        height="300px"
                      />
                      {pickupDistance !== null && (
                        <p className="text-xs text-ink-500 mt-2 flex items-center gap-1">
                          <Navigation className="w-3 h-3" />
                          {pickupDistance < 1
                            ? `${Math.round(pickupDistance * 1000)} m from your pinned location`
                            : `${pickupDistance.toFixed(1)} km from your pinned location`}
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Voucher input */}
              <div className="mt-5 pt-5 border-t border-ink-100">
                <label className="text-xs font-medium text-ink-700 mb-1.5 block flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5" /> Promo Code
                </label>
                {appliedVoucher ? (
                  <div className="flex items-center justify-between p-3 bg-sage-50 rounded-lg border border-sage-200">
                    <div className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-sage-600" />
                      <div>
                        <p className="text-sm font-medium text-sage-800">{appliedVoucher.code}</p>
                        <p className="text-xs text-sage-600">
                          {appliedVoucher.discount_type === 'PERCENTAGE'
                            ? `${appliedVoucher.discount_value}% off`
                            : `$${appliedVoucher.discount_value} off`}
                          {appliedVoucher.description ? ` — ${appliedVoucher.description}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-sage-700">-{formatPrice(discountAmount)}</span>
                      <button onClick={handleRemoveVoucher} className="p-1 rounded hover:bg-sage-100 transition-colors">
                        <X className="w-4 h-4 text-sage-600" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleApplyVoucher} className="flex gap-2">
                    <input
                      type="text"
                      value={voucherCode}
                      onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                      placeholder="Enter promo code"
                      className="input-field flex-1 uppercase tracking-wide"
                    />
                    <button type="submit" disabled={voucherLoading || !voucherCode.trim()} className="btn-secondary px-4">
                      {voucherLoading ? '...' : 'Apply'}
                    </button>
                  </form>
                )}
                {voucherError && (
                  <p className="text-xs text-terracotta-600 flex items-center gap-1 mt-2">
                    <AlertCircle className="w-3 h-3" />{voucherError}
                  </p>
                )}
                <p className="text-xs text-ink-400 mt-2">Try: WELCOME10, VINTAGE15, SAVE25, APPAREL10</p>
              </div>

              <div className="flex gap-2 mt-4">
                <div className="flex items-center gap-1.5 text-xs text-ink-500">
                  <Truck className="w-3.5 h-3.5" />
                  {deliveryMode === 'pickup' ? 'Local pickup in Cebu' : 'Local courier within Cebu'}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-ink-500">
                  <Leaf className="w-3.5 h-3.5" /> Carbon offset included
                </div>
              </div>

              <button
                onClick={() => {
                  if (cebuAddressValid) setStep('review');
                }}
                disabled={!cebuAddressValid}
                className="w-full btn-primary mt-5 py-3 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Continue to Review
              </button>
            </div>
          )}

          {step === 'review' && (
            <div className="card p-6 animate-slide-down">
              <h2 className="text-sm font-medium text-ink-900 mb-4">Review Your Order</h2>

              <div className="space-y-3 mb-4">
                {items.map((item) => (
                  <div key={item.listing.id} className="flex gap-3 pb-3 border-b border-ink-100 last:border-0">
                    <div className="w-16 h-20 rounded-lg overflow-hidden bg-ink-100 shrink-0">
                      {item.listing.images && item.listing.images[0] && (
                        <img src={item.listing.images[0]} alt="" className="w-full h-full object-cover" />
                      )}
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-ink-900 line-clamp-1">{item.listing.title}</p>
                      {item.listing.boutiques && <p className="text-xs text-ink-500">{item.listing.boutiques.name}</p>}
                      <p className="text-sm font-semibold text-ink-900 mt-1">{formatPrice(Number(item.listing.price))}</p>
                      {user?.id && item.listing.boutiques?.seller_id === user.id && (
                        <button
                          type="button"
                          onClick={() => navigate({ name: 'sell', listingId: item.listing.id })}
                          className="mt-1 text-xs font-medium text-ink-700 underline"
                        >
                          Edit Listing
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {appliedVoucher && (
                <div className="flex items-center justify-between p-2.5 bg-sage-50 rounded-lg mb-3">
                  <span className="text-sm text-sage-700 flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5" /> {appliedVoucher.code}
                  </span>
                  <span className="text-sm font-semibold text-sage-700">-{formatPrice(discountAmount)}</span>
                </div>
              )}

              <div className="bg-ink-50 rounded-lg p-3 mb-4 text-sm">
                <p className="text-xs font-medium text-ink-700 mb-1">
                  {deliveryMode === 'pickup' ? 'Pickup at:' : 'Deliver to:'}
                </p>
                <p className="text-xs text-ink-600">
                  {deliveryMode === 'pickup'
                    ? `${selectedPickup?.name}, ${selectedPickup?.barangay || ''}, ${selectedPickup?.location || 'Cebu'}`
                    : `${name}, ${address}, ${barangay}, ${city}, Cebu, Philippines`}
                </p>
              </div>

              {selectedPickup && selectedPickup.lat && selectedPickup.lng && deliveryMode === 'pickup' && (
                <div className="mb-4">
                  <CebuMap
                    pickupLat={selectedPickup.lat}
                    pickupLng={selectedPickup.lng}
                    pickupLabel={selectedPickup.name}
                    buyerLat={lat}
                    buyerLng={lng}
                    showDistance
                    height="200px"
                  />
                </div>
              )}

              <section className="mb-4">
                <h3 className="text-xs font-medium text-ink-700 mb-2">Payment method</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMode('stripe')}
                    className={cn(
                      'rounded-lg border-2 p-3 text-left transition-colors',
                      paymentMode !== 'cash_on_delivery' ? 'border-ink-900 bg-ink-50' : 'border-ink-200 hover:border-ink-300',
                    )}
                  >
                    <span className="mb-2 flex items-center gap-2 text-sm font-medium text-ink-900">
                      <CreditCard className="h-5 w-5 shrink-0" /> Stripe online checkout
                    </span>
                    <span className="block text-xs text-ink-500">Pay securely on Stripe. Available payment methods depend on your location.</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('cash_on_delivery')}
                    className={cn(
                      'rounded-lg border-2 p-3 text-left transition-colors',
                      paymentMode === 'cash_on_delivery' ? 'border-ink-900 bg-ink-50' : 'border-ink-200 hover:border-ink-300',
                    )}
                  >
                    <span className="mb-2 flex items-center gap-2 text-sm font-medium text-ink-900">
                      <CashOnReceiptIcon /> Pay on receipt
                    </span>
                    <span className="block text-xs text-ink-500">
                      Pay the seller or courier when you receive your item.
                    </span>
                  </button>
                </div>
              </section>

              <div className="flex items-center gap-2 mb-4 p-3 bg-sage-50 rounded-lg">
                <Shield className="w-5 h-5 text-sage-600 shrink-0" />
                <p className="text-xs text-sage-800">
                  {paymentMode === 'cash_on_delivery'
                    ? <>Pay <strong>{formatPrice(finalTotal)}</strong> directly to the seller or courier when your item arrives. No online payment is collected.</>
                    : <>Pay <strong>{formatPrice(finalTotal)}</strong> online through Stripe Checkout. Items are reserved while you complete payment.</>}
                </p>
              </div>

              <div className="flex gap-2">
                <button onClick={() => setStep('shipping')} className="btn-secondary flex-1">Edit</button>
                <button onClick={handlePlaceOrder} disabled={processing || selfOwnedItems.length > 0} className="btn-terracotta flex-1 py-3">
                  {processing
                    ? paymentMode === 'cash_on_delivery'
                      ? 'Placing order…'
                      : 'Redirecting to Stripe...'
                    : paymentMode === 'cash_on_delivery'
                      ? `Place order — pay ${formatPrice(finalTotal)} on receipt`
                      : `Pay online — ${formatPrice(finalTotal)}`}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-1">
          <div className="card p-5 sticky top-20">
            <h2 className="text-sm font-medium text-ink-900 mb-4">Summary</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between text-ink-600">
                <span>{items.length} item{items.length !== 1 ? 's' : ''}</span>
                <span>{formatPrice(total)}</span>
              </div>
              {discountAmount > 0 && (
                <div className="flex justify-between text-sage-600">
                  <span>Discount</span>
                  <span>-{formatPrice(discountAmount)}</span>
                </div>
              )}
              <div className="flex justify-between text-ink-600">
                <span>{deliveryMode === 'pickup' ? 'Pickup' : 'Courier Delivery'}</span>
                <span className="text-sage-600">Free</span>
              </div>
              <div className="border-t border-ink-100 pt-2 mt-2 flex justify-between font-semibold text-ink-900">
                <span>Total</span>
                <span className="font-serif text-lg">{formatPrice(finalTotal)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function StepDot({ active, done, label }: { active: boolean; done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${active ? 'bg-ink-900 text-cream' : done ? 'bg-sage-500 text-white' : 'bg-ink-100 text-ink-400'}`}>
        {done ? <Check className="w-3.5 h-3.5" /> : label.charAt(0)}
      </div>
      <span className={`text-xs font-medium ${active ? 'text-ink-900' : 'text-ink-400'}`}>{label}</span>
    </div>
  );
}

function CashOnReceiptIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 32" className="h-7 w-10 shrink-0" fill="none">
      <rect x="4" y="3" width="30" height="18" rx="3" stroke="currentColor" strokeWidth="2" />
      <circle cx="19" cy="12" r="4" stroke="currentColor" strokeWidth="2" />
      <path d="M7 8c2.5 0 3-1 3-3M31 8c-2.5 0-3-1-3-3M7 16c2.5 0 3 1 3 3M31 16c-2.5 0-3 1-3 3M8 27h17l8-5a2 2 0 0 0-2-3l-7 3h-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
