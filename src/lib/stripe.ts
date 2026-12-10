import { supabase } from './supabase';

export type StripeCheckoutInput = {
  items: { listing_id: string; amount: number; title?: string }[];
  shipping_address: string;
  voucher_code: string | null;
  delivery_method: 'courier' | 'pickup';
  success_url: string;
  cancel_url: string;
};

export type StripeConfirmResult = {
  success: boolean;
  already_fulfilled?: boolean;
  order_ids?: string[];
  discount_amount?: number;
};

function invokeError(error: { message?: string } | null, data: unknown, fallback: string) {
  if (error?.message) return new Error(error.message);
  if (data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string') {
    return new Error((data as { error: string }).error);
  }
  return new Error(fallback);
}

export async function createStripeCheckout(input: StripeCheckoutInput) {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: { action: 'create', ...input },
  });
  if (error || !data?.checkout_url || !data?.checkout_session_id) {
    throw invokeError(error, data, 'Unable to start Stripe Checkout. Try again or contact support.');
  }
  return data as { checkout_url: string; checkout_session_id: string };
}

export async function createAuctionStripeCheckout(input: {
  order_id: string;
  success_url: string;
  cancel_url: string;
}) {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: { action: 'create_auction_payment', ...input },
  });
  if (error || !data?.checkout_url || !data?.checkout_session_id) {
    throw invokeError(error, data, 'Unable to start the auction payment. Try again or contact support.');
  }
  return data as { checkout_url: string; checkout_session_id: string };
}

export async function confirmStripeCheckout(checkoutSessionId: string) {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: { action: 'confirm', checkout_session_id: checkoutSessionId },
  });
  if (error || !data?.success) {
    throw invokeError(error, data, 'Stripe payment could not be confirmed.');
  }
  return data as StripeConfirmResult;
}

export async function cancelStripeCheckout(checkoutSessionId: string) {
  const { data, error } = await supabase.functions.invoke('stripe-checkout', {
    body: { action: 'cancel', checkout_session_id: checkoutSessionId },
  });
  if (error || !data?.success) {
    throw invokeError(error, data, 'Stripe Checkout could not be safely cancelled.');
  }
  return data as { success: true; cancelled?: boolean; order_already_created?: boolean; order_ids?: string[] };
}

export const STRIPE_SESSION_KEY = 'thriftsync-stripe-session';
export const STRIPE_AUCTION_SESSION_KEY = 'thriftsync-stripe-auction-session';
