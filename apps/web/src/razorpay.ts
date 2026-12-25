export type Payment = { razorpayOrderId: string; amount: number; currency: string; keyId: string };

const SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let loading: Promise<void> | undefined;

function load() {
  return (loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SRC;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = undefined; // so the next try loads it again
      reject(new Error('The payment window did not load. Check your connection and try again.'));
    };
    document.head.append(script);
  }));
}

/** Opens Razorpay Checkout. True when it reports success, which is not proof of payment; false when the buyer closed it. */
export async function checkout(p: Payment, description: string): Promise<boolean> {
  await load();
  return new Promise((resolve) => {
    new (window as any).Razorpay({
      key: p.keyId,
      order_id: p.razorpayOrderId,
      amount: p.amount, // already in paise
      currency: p.currency,
      name: 'Provenance',
      description,
      theme: { color: '#b80f56' },
      handler: () => resolve(true),
      modal: { ondismiss: () => resolve(false) },
    }).open();
  });
}
