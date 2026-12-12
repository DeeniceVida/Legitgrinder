
import React, { useState, useEffect, useRef } from 'react';
import {
  CaretRight, Minus, Plus, Star, Package, Clock, Truck, WarningCircle,
  MagnifyingGlass, ArrowUpRight, YoutubeLogo, ShareNetwork, Check, X, WhatsappLogo
} from '@phosphor-icons/react';
import { Availability, Product, ProductVariation, OrderStatus } from '../types';
import { WHATSAPP_NUMBER } from '../constants';
import { getStockStatus, createInvoice, verifyPaystackPayment, decrementProductStock, decrementVariantOptions, fetchLiveStock, sendInvoiceEmail } from '../services/supabaseData';
import { priceForSelection, fromPriceOf, needsVariantForPrice, publicStockLabel, effectiveStock, isAccessory, variantInStock, isPurchasable, sellableQuantity, soldOutOptionGroups, shelveProducts } from '../utils/productPricing';
import { logProductEnquiry } from '../services/enquiries';
import { logSentEmail } from '../services/sentEmails';
import RestockNotify from '../components/RestockNotify';
import GroupBuyPoster from '../components/GroupBuyPoster';
import { GroupCampaign, fetchGroupCampaigns as fetchAllCampaigns } from '../services/groupBuys';
import { PaystackButton } from 'react-paystack';
import PickupSlotPicker, { Fulfilment } from '../components/PickupSlotPicker';
import { fetchBookingSettings, bookPickup } from '../services/bookings';
import { BookingSettings, formatDateLong } from '../utils/bookings';
import { supabase } from '../lib/supabase';
import SafeImage from '../components/SafeImage';
import { Reveal } from '../components/Motion';
import FeaturedCarousel from '../components/FeaturedCarousel';
import { useSearchParams, useNavigate } from 'react-router-dom';

interface ShopProps {
  products: Product[];
  onUpdateProducts?: (products: Product[]) => void;
}

const Shop: React.FC<ShopProps> = ({ products, onUpdateProducts }) => {
  const [user, setUser] = useState<any>(null);
  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [selectedVariations, setSelectedVariations] = useState<Record<string, ProductVariation>>({});
  // Running group buys shown in the poster slot above the featured carousel.
  const [groupCampaigns, setGroupCampaigns] = useState<GroupCampaign[]>([]);
  const [activeAccordion, setActiveAccordion] = useState<string | null>('description');
  const [showPaystack, setShowPaystack] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  /** Which shelf the grid is showing: everything, in Nairobi now, or on order. */
  const [stockFilter, setStockFilter] = useState<'all' | 'ready' | 'import'>('all');
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedImageUrl, setExpandedImageUrl] = useState<string | null>(null);
  /** Set when the live stock check finds the shelf emptier than the page thought. */
  const [stockWarning, setStockWarning] = useState<string | null>(null);
  const [checkingStock, setCheckingStock] = useState(false);
  /**
   * Where the receipt goes. Guests used to check out as the placeholder
   * address `client@legitgrinder.com`, so every website sale was anonymous:
   * no receipt could be sent and the buyer never reached the mailing list.
   */
  const [buyerEmail, setBuyerEmail] = useState('');

  // Hub collection. Off until the owner switches pickups on in Admin → Bookings,
  // and while off the checkout is exactly what it was. ?preview=bookings shows it
  // early; the database still refuses to book a slot for anyone but an admin.
  const [bookingSettings, setBookingSettings] = useState<BookingSettings | null>(null);
  const [fulfilment, setFulfilment] = useState<Fulfilment>(null);
  const [fulfilmentError, setFulfilmentError] = useState<string | null>(null);
  useEffect(() => { fetchBookingSettings().then(setBookingSettings); }, []);
  const pickupPreview = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('preview') === 'bookings';
  /** Only items we hold can be collected — an import has nothing on the shelf yet. */
  const offersPickup = (item: Product) => !!bookingSettings
    && (bookingSettings.pickupsEnabled || pickupPreview)
    && item.availability === Availability.LOCAL;
  const [emailError, setEmailError] = useState<string | null>(null);
  /** Targets for the sticky bar's buttons. */
  const optionsRef = useRef<HTMLDivElement>(null);
  const buyRef = useRef<HTMLDivElement>(null);

  // Derived state to replace selectedProduct state
  const productIdParam = searchParams.get('product');
  const selectedProduct = productIdParam ? products.find(p => p.id === productIdParam) || null : null;

  // Reset states when selected product changes
  useEffect(() => {
    setSelectedImageIdx(0);
    setQuantity(1);
    setSelectedVariations({});
    setActiveAccordion('description');
    setExpandedImageUrl(null);
    setStockWarning(null);
    if (productIdParam) window.scrollTo(0, 0);
  }, [productIdParam]);

  /**
   * Choosing a thinner option has to pull the quantity down with it. You could
   * otherwise set 5 while nothing was selected, then pick the size with one
   * piece left and still check out with 5 of it.
   */
  useEffect(() => {
    if (!selectedProduct) return;
    const max = sellableQuantity(selectedProduct, Object.values(selectedVariations) as ProductVariation[]);
    if (Number.isFinite(max) && quantity > max) setQuantity(Math.max(1, max));
  }, [selectedVariations, selectedProduct, quantity]);

  // Restock emails link straight to a size, e.g. /shop?product=<id>&variant=<name>.
  // Pre-select that option so the shopper lands ready to buy (Amazon-style).
  // Uses selectedProduct so the matched object is the SAME reference the option
  // buttons compare against (they check selection by identity).
  useEffect(() => {
    const variantParam = searchParams.get('variant');
    if (!variantParam || !selectedProduct?.variations?.length) return;
    const match = selectedProduct.variations.find(
      v => (v.name || '').trim().toLowerCase() === variantParam.trim().toLowerCase()
    );
    // Only if it's still there. A restock email or a shared link would
    // otherwise select a sold-out size for them, walking straight past the
    // disabled button that exists to stop exactly that.
    if (match && variantInStock(match, selectedProduct)) {
      setSelectedVariations(prev => ({ ...prev, [match.type]: match }));
    }
  }, [selectedProduct]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load group-buy campaigns (public read) for the poster.
  useEffect(() => {
    fetchAllCampaigns().then(setGroupCampaigns).catch(() => {});
  }, []);

  // Fetch logged in user for metadata
  useEffect(() => {
    const getUser = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      setUser(session?.user || null);
    };
    getUser();
  }, []);

  // Force LIVE key for production readiness (overrides .env if needed for immediate go-live)
  const PAYSTACK_PUBLIC_KEY = 'pk_live_b11692e8994766a02428b1176fc67f4b8b958974';

  /**
   * Option groups the shopper still has to choose from. Capacity is optional,
   * and so are accessories — a container is something you may add to a board,
   * not a decision you must make before buying one.
   */
  const missingVariationTypes = (p: Product): string[] =>
    Array.from(new Set((p.variations || []).map(v => v.type || 'Other')))
      .filter(type => type.toLowerCase() !== 'capacity')
      .filter(type => !isAccessory({ type } as ProductVariation))
      .filter(type => !selectedVariations[type]);

  const handleWhatsAppInquiry = (p: Product) => {
    const missingVariations = missingVariationTypes(p);
    if (missingVariations.length > 0) {
      alert(`Please select your preferred ${missingVariations.join(' and ')} before continuing.`);
      return;
    }

    const selectedVarsList = Object.values(selectedVariations) as ProductVariation[];

    // The buy button was guarded but this one never was, so a sold-out option
    // could still be ordered over WhatsApp — which is how it actually happened.
    const goneOption = selectedVarsList.find(v => !variantInStock(v, p));
    if (goneOption) {
      setStockWarning(`${goneOption.name} is out of stock. Please choose another option.`);
      setSelectedVariations(prev => {
        const next = { ...prev };
        delete next[goneOption.type || 'Other'];
        return next;
      });
      optionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!isPurchasable(p)) {
      setStockWarning('This is out of stock right now. Leave your email below and we\'ll tell you the moment it\'s back.');
      return;
    }
    const totalPrice = priceForSelection(p, selectedVarsList);

    const varTextStrings = selectedVarsList.map((v: ProductVariation) => `${v.type}: ${v.name}`);
    const varText = varTextStrings.length > 0 ? ` (Selected: ${varTextStrings.join(', ')})` : '';

    // Record the enquiry so the piece can be reserved against a possible sale
    // and chased up later. Best-effort: a logging failure must never stop the
    // customer reaching WhatsApp.
    logProductEnquiry({
      productId: p.id,
      productName: p.name,
      variant: varTextStrings.join(', ') || undefined,
      quantity,
      unitPriceKES: totalPrice,
    }).catch(() => {});

    const text = encodeURIComponent(`Hi LegitGrinder, I'm interested in buying ${p.name}${varText}.\nQuantity: ${quantity}\nTotal Price: KES ${(totalPrice * quantity).toLocaleString()}`);
    window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${text}`, '_blank');
  };

  const handleShare = (e: React.MouseEvent, product: Product) => {
    e.stopPropagation();
    const shareUrl = `${window.location.origin}/shop?product=${product.id}`;
    navigator.clipboard.writeText(shareUrl).then(() => {
      setCopiedId(product.id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  };

  const handlePaystackSuccess = async (response: any, product: Product) => {
    setPaymentLoading(true);
    const trackingCode = response.reference;
    const selectedVarsList = Object.values(selectedVariations) as ProductVariation[];
    const totalPrice = priceForSelection(product, selectedVarsList);

    const varTextStrings = selectedVarsList.map((v: ProductVariation) => `${v.type}: ${v.name}`);
    const fullProductName = product.name + (varTextStrings.length > 0 ? ` (${varTextStrings.join(', ')})` : '');

    // Needed after the sync to hand an in-stock buyer straight to the delivery
    // form — the order number it books against, and the email not to re-ask for.
    let createdInvoiceNumber: string | undefined;
    let receiptEmail = '';

    const performSync = async () => {
      try {
        // 1. Verify on backend (Phase 5 Secure Flow)
        const verification = await verifyPaystackPayment(response.reference);

        if (!verification.success) {
          const errorMsg = verification.error?.message || verification.data?.message || "Unknown verification failure.";
          console.error("Payment verification failed:", errorMsg);
          // We continue to invoice creation anyway in case it's a transient verification issue
        }

        // 2. Create Invoice
        const { data: { user: authUser } } = await supabase.auth.getUser();

        const receiptTo = authUser?.email || buyerEmail.trim();
        receiptEmail = receiptTo || '';

        const invoiceResult = await createInvoice({
          userId: authUser?.id,
          clientName: authUser?.user_metadata?.full_name || 'Guest Elite',
          clientEmail: receiptTo || undefined,
          productName: fullProductName,
          quantity: quantity,
          totalKES: totalPrice * quantity,
          isPaid: true,
          status: OrderStatus.RECEIVED_BY_AGENT,
          paystackReference: response.reference
        });

        if (!invoiceResult.success) {
          console.error("Database record failed:", invoiceResult.error);
        }
        createdInvoiceNumber = invoiceResult.invoiceNumber;

        // 2a. The collection slot chosen before paying. Best-effort: the sale
        //     stands either way, and the slot is on the owner's alert below.
        if (fulfilment?.mode === 'collect' && invoiceResult.invoiceNumber) {
          await bookPickup({
            invoiceNumber: invoiceResult.invoiceNumber,
            name: authUser?.user_metadata?.full_name || undefined,
            email: receiptTo || undefined,
            item: fullProductName,
            date: fulfilment.date,
            slot: fulfilment.label,
          }).catch(() => {});
        }

        // 2b. The buyer's own receipt. Paid means paid — they should not have
        //     to ask for proof, and on a six-figure order they will want it
        //     before they have finished reading the WhatsApp message.
        //     keepalive, because the redirect below would otherwise abort it.
        if (receiptTo && invoiceResult.invoiceNumber) {
          sendInvoiceEmail({
            to: receiptTo,
            kind: 'receipt',
            invoiceNumber: invoiceResult.invoiceNumber,
            clientName: authUser?.user_metadata?.full_name || 'Guest Elite',
            productName: fullProductName,
            items: [{ name: fullProductName, quantity, priceKES: totalPrice }],
            currency: 'KES',
            totalKES: totalPrice * quantity,
            amountPaidKES: totalPrice * quantity,
            balanceKES: 0,
            reference: response.reference,
            trackUrl: `${window.location.origin}/tracking?id=${trackingCode}`,
          }, true).catch(() => {});
        }

        // 3. Deduct purchased pieces from stock (locally-stocked items only —
        //    "Import on Order" items are sourced per order and hold no stock)
        if (product.availability === Availability.LOCAL) {
          const trackedVariants = selectedVarsList.filter((v: ProductVariation) => typeof v.stockCount === 'number');
          if (trackedVariants.length > 0) {
            // EVERY chosen option comes off, not just the first. Someone buying a
            // board and a container is buying two things, and the container used
            // to stay on the shelf. The product's own count drops once for the
            // sale, inside the one function call.
            const newVariants = await decrementVariantOptions(
              product.id,
              trackedVariants.map((v: ProductVariation) => ({ type: v.type, name: v.name })),
              quantity,
            );
            if (onUpdateProducts) {
              onUpdateProducts(products.map(p => p.id === product.id
                ? { ...p, stockCount: Math.max(0, (p.stockCount || 0) - quantity), ...(newVariants ? { variations: newVariants } : {}) }
                : p));
            }
          } else {
            const newQty = await decrementProductStock(product.id, quantity);
            if (newQty !== null && onUpdateProducts) {
              onUpdateProducts(products.map(p => p.id === product.id ? { ...p, stockCount: newQty } : p));
            }
          }
        }
      } catch (err) {
        console.error("Background sync error:", err);
      }
    };

    // Give the record-keeping a moment to land before handing the browser to
    // WhatsApp. Navigating away aborts anything still in flight, and an
    // aborted request here is a sale with no invoice, no receipt and no stock
    // deduction. Capped so a slow database can never strand a paying customer
    // on a spinner — payment has already succeeded either way.
    await Promise.race([
      performSync().catch(console.error),
      new Promise(resolve => setTimeout(resolve, 6000)),
    ]);

    // Tell the owner server-side. The WhatsApp hand-off below only reaches him
    // if the customer presses send, so a closed tab used to mean a silent sale.
    fetch('/api/sale-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Survives the redirect below — without it the alert was a race the
      // WhatsApp hand-off usually won.
      keepalive: true,
      body: JSON.stringify({
        productName: product.name,
        variant: varTextStrings.join(', ') || undefined,
        quantity,
        totalKES: totalPrice * quantity,
        currency: 'KES',
        reference: trackingCode,
        customerName: user?.user_metadata?.full_name || undefined,
        customerEmail: user?.email || undefined,
        trackUrl: `${window.location.origin}/tracking?id=${trackingCode}`,
        stockLeft: effectiveStock(product) - quantity,
        pickup: fulfilment?.mode === 'collect'
          ? `${formatDateLong(fulfilment.date)}, ${fulfilment.label}`
          : fulfilment?.mode === 'deliver' ? 'Delivery requested' : undefined,
      }),
    })
      .then(async r => {
        const d = await r.json().catch(() => ({} as any));
        logSentEmail({
          kind: 'sale-alert', recipient: 'orders@legitgrinder.com',
          subject: `Paid · ${fullProductName}`,
          status: r.ok && d.success ? 'sent' : 'failed',
          error: r.ok && d.success ? undefined : (d.error || `HTTP ${r.status}`),
          reference: trackingCode,
        });
      })
      .catch(e => logSentEmail({
        kind: 'sale-alert', recipient: 'orders@legitgrinder.com',
        status: 'failed', error: e?.message, reference: trackingCode,
      }));

    // 3a. An item we already hold goes out now, so ask where to take it while
    //     they are still on the page — otherwise the address is chased over
    //     WhatsApp and the rider's dashboard stays empty until someone types
    //     it in. The form books the job against this order and assigns the
    //     rider; the fee is still paid to the rider at the door. Someone who
    //     booked a collection slot is coming to us, so they never see this.
    if (product.availability === Availability.LOCAL && fulfilment?.mode !== 'collect') {
      try { sessionStorage.setItem('lg.checkout.email', receiptEmail || ''); } catch { /* private window */ }
      const q = new URLSearchParams({
        order: createdInvoiceNumber || trackingCode,
        item: fullProductName,
        from: 'cbd',
        paid: '1',
      });
      setPaymentLoading(false);
      navigate(`/request-delivery?${q.toString()}`);
      return;
    }

    // 3. ALWAYS Close the loop with Admin via WhatsApp (Include Tracking Code)
    const trackingLink = `https://legitgrinder.com/tracking?id=${trackingCode}`;
    const whatsappMsg = encodeURIComponent(
      `✅ SUCCESSFUL PAYMENT\n\n` +
      `Tracking Code: ${trackingCode}\n` +
      `Item: ${product.name}\n` +
      `Quantity: ${quantity}\n` +
      `Total: KES ${(totalPrice * quantity).toLocaleString()}\n` +
      (fulfilment?.mode === 'collect'
        ? `Collection: ${formatDateLong(fulfilment.date)}, ${fulfilment.label}\n`
        : fulfilment?.mode === 'deliver' ? `Delivery: please send me the rider link\n` : '') +
      `\n` +
      `Track Status here: ${trackingLink}\n\n` +
      `Please confirm receipt and start agent processing.`
    );

    const waUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${whatsappMsg}`;

    // IMMEDIATE REDIRECTION (Bulletproof with fallback)
    try {
      window.location.href = waUrl;
    } catch (e) {
      console.error("Redirection failed, opening in new window:", e);
      window.open(waUrl, '_blank');
    }

    // Clean up
    const newParams = new URLSearchParams(searchParams);
    newParams.delete('product');
    setSearchParams(newParams);
    setPaymentLoading(false);
  };

  const categories = ['All', ...Array.from(new Set(products.map(p => p.category).filter(Boolean)))];

  const filteredProducts = products.filter(p => {
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.category.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = selectedCategory === 'All' || p.category === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  /**
   * The shop in the order a buyer cares about.
   *
   * Everything used to sit in one undifferentiated list, so stock sitting in
   * Nairobi — the things that can be paid for and collected today — was buried
   * among items that take three weeks to arrive. Nothing was wrong with those
   * products; you just had to scroll to find them.
   */
  const shelves = shelveProducts(filteredProducts);

  const openProduct = (id: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('product', id);
    setSearchParams(params);
  };

  /* ================================================================
     PRODUCT DETAIL VIEW
     ================================================================ */
  if (selectedProduct) {
    const p = selectedProduct;
    const isLocal = p.availability === Availability.LOCAL;
    const basePrice = p.discountPriceKES || p.priceKES;
    const selectedVarsList = Object.values(selectedVariations) as ProductVariation[];
    // A variant's price IS the price — see utils/productPricing.
    const currentPrice = priceForSelection(p, selectedVarsList);
    const fromPrice = fromPriceOf(p);
    const needsVariant = needsVariantForPrice(p, selectedVarsList);

    // Use image from the last selected variation that has an image
    const variationWithImage = [...selectedVarsList].reverse().find((v: ProductVariation) => v.imageUrl);
    const displayImage = variationWithImage ? variationWithImage.imageUrl : p.imageUrls[selectedImageIdx];

    return (
      // Extra bottom padding on small screens so the sticky summary never
      // covers the last of the content.
      <div className="bg-brand-bg min-h-screen pt-32 pb-44 lg:pb-28 px-6">
        {expandedImageUrl && (
          <div className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4 backdrop-blur-sm cursor-zoom-out" onClick={() => setExpandedImageUrl(null)}>
            <img src={expandedImageUrl} className="max-w-full max-h-full object-contain animate-in zoom-in duration-300" alt="Expanded view" />
            <button onClick={() => setExpandedImageUrl(null)} aria-label="Close image" className="absolute top-6 right-6 w-12 h-12 bg-white/10 rounded-full flex items-center justify-center text-white hover:bg-white/20 transition-all">
              <X size={24} />
            </button>
          </div>
        )}
        <div className="max-w-7xl mx-auto">
          {/* TOP NAVIGATION / BREADCRUMBS */}
          <nav className="flex items-center justify-between mb-10">
            <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.2em] text-gray-400">
              <button
                onClick={() => {
                  if (window.history.length > 2) {
                    navigate(-1);
                  } else {
                    const newParams = new URLSearchParams(searchParams);
                    newParams.delete('product');
                    setSearchParams(newParams, { replace: true });
                  }
                }}
                className="hover:text-gray-900 transition-colors flex items-center gap-1"
              >
                Shop
              </button>
              <CaretRight size={12} weight="bold" />
              <span className="text-gray-900">{p.category || 'Products'}</span>
            </div>
            <button
              onClick={(e) => handleShare(e, p)}
              className="px-5 py-3 bg-white border border-gray-100 rounded-full text-[10px] font-black uppercase tracking-widest hover:bg-[#3D8593] hover:text-white transition-all shadow-sm flex items-center gap-2"
            >
              {copiedId === p.id ? (
                <><Check size={16} weight="bold" /> Link Copied</>
              ) : (
                <><ShareNetwork size={16} /> Share</>
              )}
            </button>
          </nav>

          <div className="grid lg:grid-cols-2 gap-10 lg:gap-20 items-start">
            {/* LEFT: GALLERY */}
            <div className="space-y-5 relative lg:sticky lg:top-32">
              <div
                className="aspect-square bg-white rounded-[2.5rem] overflow-hidden border border-gray-100 relative group cursor-zoom-in shadow-sm"
                onClick={() => setExpandedImageUrl(displayImage)}
              >
                {/* contain, not cover. A square frame around a 4:3 photo was
                    slicing 15% off the sides — on the pegboard that took the
                    dimension labels with it, so the buyer literally could not
                    see the whole product. Letterboxing is the lesser evil. */}
                <SafeImage
                  src={displayImage}
                  className="w-full h-full object-contain animate-in fade-in zoom-in-95 duration-700"
                  alt={p.name}
                />
                <div className={`absolute top-6 left-6 px-4 py-2 rounded-full text-[10px] font-black uppercase tracking-[0.2em] shadow-lg backdrop-blur-md ${p.availability === Availability.IMPORT ? 'bg-[#3D8593]/95 text-white' :
                  effectiveStock(p) === 0 ? 'bg-red-500/90 text-white' :
                    'bg-emerald-500/90 text-white'
                  }`}>
                  {p.availability === Availability.IMPORT ? 'Import on Order' : publicStockLabel(effectiveStock(p))}
                </div>
              </div>

              {p.imageUrls.length > 1 && (
                <div className="grid grid-cols-4 gap-4">
                  {p.imageUrls.map((url, idx) => (
                    <button
                      key={idx}
                      onClick={() => setSelectedImageIdx(idx)}
                      aria-label={`View image ${idx + 1}`}
                      className={`aspect-square rounded-2xl overflow-hidden border-2 transition-all duration-400 ${selectedImageIdx === idx ? 'border-[#3D8593]' : 'border-transparent opacity-50 hover:opacity-100'
                        }`}
                    >
                      <SafeImage src={url} className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* RIGHT: DETAILS */}
            <div className="flex flex-col">
              <div className="mb-8">
                <p className="eyebrow text-[#3D8593] mb-3">{p.category || 'Verified Import'}</p>
                <h1 className="text-4xl md:text-5xl font-bold text-gray-900 mb-5 tracking-tighter leading-[1.05]">{p.name}</h1>
                <div className="flex items-baseline gap-3">
                  {needsVariant && <span className="text-sm font-black uppercase tracking-widest text-gray-400">From</span>}
                  <span className="text-4xl font-black text-gray-900 tracking-tight">
                    KES {((needsVariant ? fromPrice : currentPrice) * quantity).toLocaleString()}
                  </span>
                  {p.discountPriceKES && !(p.variations || []).some(v => (v.priceKES || 0) > 0) && (
                    <span className="text-lg text-gray-400 line-through font-light">KES {(p.priceKES * quantity).toLocaleString()}</span>
                  )}
                </div>
                {needsVariant && (
                  <p className="text-[11px] font-bold text-[#FF9900] mt-2">Select an option below to see its exact price</p>
                )}
                {/* With an extra chosen, the total alone leaves them working out
                    what the extra cost. Show the sum. */}
                {!needsVariant && selectedVarsList.some(v => isAccessory(v) && (v.priceKES || 0) > 0) && (
                  <p className="text-[12px] font-medium text-gray-500 mt-2">
                    {(() => {
                      const main = selectedVarsList.filter(v => !isAccessory(v) && (v.priceKES || 0) > 0);
                      const item = main.length ? Math.max(...main.map(v => v.priceKES || 0)) : basePrice;
                      const itemName = main.find(v => (v.priceKES || 0) === item)?.name;
                      const extras = selectedVarsList.filter(v => isAccessory(v) && (v.priceKES || 0) > 0);
                      return (
                        <>
                          {itemName || 'Item'} KES {item.toLocaleString()}
                          {extras.map(v => (
                            <span key={v.name} className="text-[#b36b00] font-bold"> + {v.name} KES {(v.priceKES || 0).toLocaleString()}</span>
                          ))}
                          {quantity > 1 && <span className="text-gray-400"> × {quantity}</span>}
                        </>
                      );
                    })()}
                  </p>
                )}
              </div>

              {/* VARIATIONS / CONFIGURATIONS */}
              {Array.isArray(p.variations) && p.variations.length > 0 && (
                <div ref={optionsRef} className="mb-8 space-y-5 scroll-mt-24">
                  {Object.entries(
                    (p.variations || []).reduce((groups: Record<string, ProductVariation[]>, v: ProductVariation) => {
                      const type = v.type || 'Other';
                      if (!groups[type]) groups[type] = [];
                      groups[type].push(v);
                      return groups;
                    }, {} as Record<string, ProductVariation[]>)
                  ).map(([type, variations]: [string, ProductVariation[]]) => {
                    // A group of extras, not a choice about the machine itself.
                    // Read from the options, because "adds on" is ticked per
                    // option — the group's name alone cannot tell you.
                    const extras = variations.length > 0 && variations.every(isAccessory);
                    return (
                    <div key={type}>
                      <p className="eyebrow text-gray-400 mb-2.5">
                        {extras ? `Add ${type}` : `Select ${type}`}
                        {extras && (
                          <span className="normal-case tracking-normal font-medium text-gray-300"> — optional</span>
                        )}
                      </p>
                      {/* Compact chips: the whole option set should fit beside
                          the photo rather than pushing it off the screen. */}
                      <div className="flex flex-wrap gap-2">
                        {variations.map((v: ProductVariation, idx: number) => {
                          const tracked = typeof v.stockCount === 'number';
                          const soldOut = !variantInStock(v, p);
                          return (
                            <button
                              key={idx}
                              disabled={soldOut}
                              onClick={() => {
                                const newSelections = { ...selectedVariations };
                                if (newSelections[type] === v) {
                                  delete newSelections[type];
                                } else {
                                  newSelections[type] = v;
                                }
                                setSelectedVariations(newSelections);
                              }}
                              aria-pressed={selectedVariations[type] === v}
                              className={`px-3.5 py-2 rounded-xl transition-all duration-200 border ${soldOut
                                ? 'border-transparent bg-neutral-100 opacity-50 cursor-not-allowed'
                                : selectedVariations[type] === v
                                  ? 'border-[#3D8593] bg-[#3D8593]/5'
                                  : 'border-neutral-200 bg-white hover:border-[#3D8593]/50'
                                }`}
                            >
                              <span className={`text-[11px] font-bold leading-none ${soldOut ? 'text-gray-400 line-through' : selectedVariations[type] === v ? 'text-[#3D8593]' : 'text-gray-900'}`}>{v.name}</span>
                              {/* An accessory's price is worth showing on the chip —
                                  it's money being added, not the item's own price. */}
                              {isAccessory(v) && (v.priceKES || 0) > 0 && !soldOut && (
                                <span className="block text-[9px] font-black text-[#FF9900] mt-0.5 leading-none">
                                  +KES {v.priceKES.toLocaleString()}
                                </span>
                              )}
                              {/* Sold out has to be visible so nobody orders air.
                                  The count itself is nobody's business but ours. */}
                              {tracked && soldOut && (
                                <span className="block text-[8px] font-black uppercase tracking-widest mt-0.5 text-rose-400">
                                  Out of stock
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}

              {/* DESCRIPTION ACCORDION */}
              <div className="mb-8 bg-white border border-gray-100 rounded-[1.75rem] overflow-hidden shadow-sm">
                <button
                  onClick={() => setActiveAccordion(activeAccordion === 'description' ? null : 'description')}
                  className="w-full px-7 py-5 flex justify-between items-center hover:bg-neutral-50 transition-colors"
                  aria-expanded={activeAccordion === 'description'}
                >
                  <span className="text-[11px] font-black uppercase tracking-[0.2em] text-gray-900">Description</span>
                  {activeAccordion === 'description' ? <Minus size={16} /> : <Plus size={16} />}
                </button>
                <div className={`overflow-hidden transition-all duration-500 ${activeAccordion === 'description' ? 'max-h-[2000px]' : 'max-h-0'}`}>
                  <div className="px-7 pb-7 text-sm text-gray-500 font-light leading-relaxed">
                    <p className="whitespace-pre-line">{p.description}</p>

                    {p.videoUrl && (
                      <div className="mt-4 pt-4 border-t border-gray-100">
                        <a
                          href={p.videoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-6 py-3 bg-[#FF9900]/10 text-[#FF9900] rounded-full text-[10px] font-black uppercase tracking-widest hover:bg-[#FF9900] hover:text-white transition-all"
                        >
                          <YoutubeLogo size={16} weight="fill" /> Watch Product Video
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* ACTION CENTER */}
              <div className="space-y-5 mb-10">
                {p.availability === Availability.IMPORT && (
                  <div className="bg-[#3D8593]/5 p-6 rounded-[1.75rem] border border-[#3D8593]/20 flex items-start gap-4">
                    <div className="w-10 h-10 bg-[#3D8593]/10 rounded-xl flex items-center justify-center shrink-0">
                      <Truck size={20} weight="duotone" className="text-[#3D8593]" />
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-[#3D8593] uppercase tracking-[0.2em] mb-1">Import Notice</p>
                      <p className="text-xs text-gray-600 font-medium leading-relaxed">
                        This item is sourced specifically for you after ordering.
                        <span className="block mt-1 font-bold text-gray-900 text-[10px] uppercase">
                          2-3 Weeks via Air | 4-5 Weeks via Sea
                        </span>
                      </p>
                    </div>
                  </div>
                )}

                {isPurchasable(p) ? (
                  <div ref={buyRef} className="flex flex-col gap-4 scroll-mt-24">
                    {stockWarning && (
                      <div className="flex items-start gap-3 bg-rose-50 border border-rose-100 rounded-2xl p-4" role="alert">
                        <WarningCircle size={20} weight="duotone" className="text-rose-500 shrink-0 mt-0.5" />
                        <p className="text-xs font-medium text-rose-900/80 leading-relaxed">{stockWarning}</p>
                      </div>
                    )}

                    {/* Where the receipt goes. Signed-in buyers already have one
                        on file, so only guests are asked. */}
                    {!user && (
                      <div>
                        <label htmlFor="buyer-email" className="text-[10px] font-black uppercase tracking-widest text-gray-400 block mb-1.5">
                          Email for your receipt
                        </label>
                        <input
                          id="buyer-email"
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          value={buyerEmail}
                          onChange={(e) => { setBuyerEmail(e.target.value); setEmailError(null); }}
                          placeholder="you@example.com"
                          aria-invalid={!!emailError}
                          className={`w-full h-[54px] bg-white border rounded-2xl px-5 text-sm font-medium outline-none transition-colors ${emailError ? 'border-rose-300 focus:border-rose-400' : 'border-gray-200 focus:border-[#3D8593]'}`}
                        />
                        <p className={`text-[11px] font-medium mt-1.5 ${emailError ? 'text-rose-500' : 'text-gray-400'}`}>
                          {emailError || 'We send your receipt and tracking link here. Nothing else.'}
                        </p>
                      </div>
                    )}

                    {offersPickup(p) && bookingSettings && (
                      <div>
                        <PickupSlotPicker
                          settings={bookingSettings}
                          value={fulfilment}
                          onChange={(f) => { setFulfilment(f); setFulfilmentError(null); }}
                        />
                        {fulfilmentError && (
                          <p className="text-[11px] font-bold text-rose-500 mt-1.5" role="alert">{fulfilmentError}</p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-4">
                      {/* QUANTITY CONTROL */}
                      <div className="flex items-center bg-white border border-gray-200 rounded-full p-2 h-[60px]">
                        <button
                          onClick={() => setQuantity(Math.max(1, quantity - 1))}
                          aria-label="Decrease quantity"
                          className="w-10 h-10 flex items-center justify-center hover:bg-neutral-100 rounded-full transition-colors"
                        >
                          <Minus size={16} />
                        </button>
                        <span className="px-4 font-black text-lg min-w-[3.5rem] text-center" aria-live="polite">{quantity}</span>
                        <button
                          onClick={() => {
                            // Cap at available stock: product-level, and tighter if a tracked variant is selected
                            let maxQty = p.availability === Availability.LOCAL ? (effectiveStock(p) || Infinity) : Infinity;
                            selectedVarsList.forEach((v: ProductVariation) => {
                              if (typeof v.stockCount === 'number') maxQty = Math.min(maxQty, v.stockCount);
                            });
                            setQuantity(Math.min(quantity + 1, Math.max(1, maxQty)));
                          }}
                          aria-label="Increase quantity"
                          className="w-10 h-10 flex items-center justify-center hover:bg-neutral-100 rounded-full transition-colors"
                        >
                          <Plus size={16} />
                        </button>
                      </div>

                      {!showPaystack ? (
                        <button
                          disabled={checkingStock}
                          onClick={async () => {
                            const missingVariations = missingVariationTypes(p);
                            if (missingVariations.length > 0) {
                              alert(`Please select your preferred ${missingVariations.join(' and ')} before continuing.`);
                              return;
                            }
                            if (!PAYSTACK_PUBLIC_KEY) {
                              alert("Payment system configuration missing. Please ensure VITE_PAYSTACK_PUBLIC_KEY is set in your environment.");
                              return;
                            }
                            // Collect or deliver is decided before money moves, so
                            // nobody pays and then discovers the hub is closed.
                            if (offersPickup(p) && !fulfilment) {
                              setFulfilmentError('Choose whether you will collect it or have it delivered.');
                              return;
                            }
                            // A sale with no address is a sale with no receipt.
                            if (!user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail.trim())) {
                              setEmailError(buyerEmail.trim()
                                ? 'That address doesn\'t look right — check it and try again.'
                                : 'Please add an email so we can send your receipt.');
                              return;
                            }

                            // The catalogue was loaded when the page opened. On a
                            // tab left sitting all afternoon — or two people on
                            // the last piece at once — that number is a guess.
                            // Ask the database before taking any money.
                            setStockWarning(null);
                            setCheckingStock(true);
                            const live = await fetchLiveStock(p.id);
                            setCheckingStock(false);

                            if (live) {
                              const fresh: Product = { ...p, stockCount: live.stockCount, variations: live.variations };
                              const chosen = (Object.values(selectedVariations) as ProductVariation[])
                                .map(v => live.variations.find((lv: any) => lv.name === v.name && (lv.type || 'Other') === (v.type || 'Other')) || v);

                              const goneEntirely = chosen.find(v => !variantInStock(v, fresh));
                              if (goneEntirely) {
                                setStockWarning(`${goneEntirely.name} has just sold out. Please choose another option.`);
                                if (onUpdateProducts) onUpdateProducts(products.map(x => x.id === p.id ? fresh : x));
                                return;
                              }

                              const available = sellableQuantity(fresh, chosen);
                              if (available <= 0) {
                                setStockWarning('This has just sold out. Leave your email below and we\'ll tell you the moment it\'s back.');
                                if (onUpdateProducts) onUpdateProducts(products.map(x => x.id === p.id ? fresh : x));
                                return;
                              }
                              if (Number.isFinite(available) && quantity > available) {
                                setQuantity(available);
                                setStockWarning(`Only ${available} left — your order has been adjusted. Press Buy Now again to continue.`);
                                if (onUpdateProducts) onUpdateProducts(products.map(x => x.id === p.id ? fresh : x));
                                return;
                              }
                            }
                            // live === null means the check itself failed. Let the
                            // sale through rather than block a real customer over
                            // a network blip — the deduction still floors at 0.

                            setShowPaystack(true);
                          }}
                          className="shine flex-1 h-[60px] bg-[#0f1a1c] text-white rounded-full font-black uppercase text-[11px] tracking-[0.25em] hover:bg-[#3D8593] transition-all shadow-xl active:scale-95 flex items-center justify-center gap-3 disabled:opacity-60"
                        >
                          {checkingStock ? 'Checking stock…' : 'Buy Now'}
                        </button>
                      ) : (
                        <div className="flex-1 flex flex-col gap-3">
                          <PaystackButton
                            className="w-full h-[60px] bg-[#3D8593] text-white rounded-full font-black uppercase text-[11px] tracking-[0.25em] hover:bg-[#0f1a1c] transition-all shadow-xl"
                            publicKey="pk_live_b11692e8994766a02428b1176fc67f4b8b958974"
                            amount={Math.round(currentPrice * 100 * quantity)}
                            currency="KES"
                            email={user?.email || buyerEmail.trim()}
                            metadata={{
                              custom_fields: [
                                { display_name: "Customer Name", variable_name: "customer_name", value: user?.user_metadata?.full_name || 'Guest Elite' },
                                { display_name: "Product", variable_name: "product", value: p.name },
                                { display_name: "Quantity", variable_name: "quantity", value: quantity }
                              ]
                            }}
                            text="Confirm Secure Payment"
                            onSuccess={(ref: any) => handlePaystackSuccess(ref, p)}
                            onClose={() => setShowPaystack(false)}
                          />
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => handleWhatsAppInquiry(p)}
                      className="w-full h-[60px] bg-[#25D366] text-white rounded-full font-black uppercase text-[11px] tracking-[0.25em] hover:bg-[#128C7E] transition-all shadow-lg flex items-center justify-center gap-3"
                    >
                      <WhatsappLogo size={20} weight="fill" /> Order via WhatsApp
                    </button>

                    {showPaystack && (
                      <button
                        onClick={() => handleWhatsAppInquiry(p)}
                        className="text-[10px] font-black uppercase tracking-[0.2em] text-[#3D8593] hover:underline text-center"
                      >
                        Wait, use WhatsApp Inquiry instead?
                      </button>
                    )}

                    {/* M-PESA FALLBACK BANNER */}
                    <div className="bg-[#0f1a1c] p-7 rounded-[1.75rem] relative overflow-hidden group">
                      <div className="flex items-start gap-4 relative z-10">
                        <div className="w-11 h-11 bg-[#FF9900]/10 rounded-2xl flex items-center justify-center shrink-0">
                          <WarningCircle size={22} weight="duotone" className="text-[#FF9900]" />
                        </div>
                        <div>
                          <p className="text-[10px] font-black text-white uppercase tracking-[0.3em] mb-2">M-Pesa Backup Option</p>
                          <p className="text-xs text-neutral-400 font-medium leading-relaxed">
                            Pay via Buy Goods Till: <span className="text-white font-black tracking-[0.2em]">853 7538</span>. Then share code on WhatsApp.
                          </p>
                        </div>
                      </div>
                      <div className="absolute top-0 right-0 w-32 h-32 bg-[#FF9900]/5 rounded-full -mr-16 -mt-16 blur-3xl group-hover:bg-[#FF9900]/10 transition-all duration-1000" aria-hidden="true"></div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Say WHICH thing ran out. "Out of stock" on a product whose
                        photo is right there reads as a mistake unless you name
                        the size that went. */}
                    {soldOutOptionGroups(p).length > 0 && (
                      <div className="mb-4 flex items-start gap-3 bg-rose-50 border border-rose-100 rounded-2xl p-5">
                        <WarningCircle size={20} weight="duotone" className="text-rose-500 shrink-0 mt-0.5" />
                        <p className="text-xs font-medium text-rose-900/80 leading-relaxed">
                          Every {soldOutOptionGroups(p).map(t => t.toLowerCase()).join(' and ')} is sold out
                          right now. Leave your email below and you'll be the first to know when it's back.
                        </p>
                      </div>
                    )}
                    <RestockNotify productId={p.id} productName={p.name} />
                  </>
                )}
              </div>

              {/* LOGISTICS CARDS */}
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-white border border-gray-100 p-6 rounded-[1.75rem] shadow-sm hover:border-[#3D8593]/30 transition-all">
                  <Package size={22} weight="duotone" className="text-[#3D8593] mb-4" />
                  <p className="text-[10px] text-gray-400 font-black uppercase tracking-widest mb-1">Logistics</p>
                  <p className="text-sm font-black text-gray-900">{isLocal ? 'In-Stock · Nairobi' : 'Air Freight'}</p>
                </div>
                <div className="bg-white border border-gray-100 p-6 rounded-[1.75rem] shadow-sm hover:border-[#3D8593]/30 transition-all">
                  <Clock size={22} weight="duotone" className="text-[#3D8593] mb-4" />
                  <p className="text-[10px] text-gray-400 font-black uppercase tracking-widest mb-1">Arrival</p>
                  <p className="text-sm font-black text-gray-900">{isLocal ? 'Immediate' : '2-3 Weeks (Air)'}</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ---------------- STICKY SUMMARY ----------------
            On a phone the price sits at the top and the options halfway down,
            so choosing a size meant scrolling up to find out what it cost. The
            total now follows you, updating as you pick, with the buy actions
            on the same strip. Desktop shows both at once, so it stays hidden
            there. */}
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-lg border-t border-neutral-200 shadow-[0_-8px_30px_rgba(15,26,28,0.08)]">
          <div className="max-w-7xl mx-auto px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            {/* What they've chosen so far — or what's still missing */}
            <p className="text-[10px] font-black uppercase tracking-widest mb-2 truncate">
              {selectedVarsList.length > 0 ? (
                <span className="text-[#3D8593]">
                  {selectedVarsList.map((v: ProductVariation) => v.name).join(' · ')}
                </span>
              ) : (
                <span className="text-gray-400">
                  {(p.variations || []).length > 0 ? 'No option chosen yet' : p.name}
                </span>
              )}
            </p>

            <div className="flex items-center gap-3">
              <div className="min-w-0">
                <div className="flex items-baseline gap-1.5">
                  {needsVariant && <span className="text-[9px] font-black uppercase tracking-widest text-gray-400">From</span>}
                  <span className="text-xl font-black text-gray-900 tracking-tight tabular-nums">
                    KES {((needsVariant ? fromPrice : currentPrice) * quantity).toLocaleString()}
                  </span>
                </div>
                {quantity > 1 && (
                  <p className="text-[10px] font-bold text-gray-400 tabular-nums">
                    {quantity} × KES {(needsVariant ? fromPrice : currentPrice).toLocaleString()}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2 ml-auto shrink-0">
                <button
                  onClick={() => handleWhatsAppInquiry(p)}
                  disabled={!isPurchasable(p)}
                  aria-label={isPurchasable(p) ? 'Order via WhatsApp' : 'Out of stock'}
                  className="w-12 h-12 rounded-full bg-[#25D366] text-white flex items-center justify-center shadow-lg active:scale-95 transition-transform disabled:bg-neutral-200 disabled:text-gray-400 disabled:shadow-none disabled:active:scale-100"
                >
                  <WhatsappLogo size={20} weight="fill" />
                </button>
                <button
                  disabled={!isPurchasable(p)}
                  onClick={() => {
                    const missing = missingVariationTypes(p);
                    // Nothing chosen yet? Take them to the options rather than
                    // scolding them with an alert.
                    if (missing.length > 0) {
                      optionsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      return;
                    }
                    buyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                  className="h-12 px-6 rounded-full bg-[#0f1a1c] text-white font-black uppercase text-[10px] tracking-[0.2em] active:scale-95 transition-transform disabled:bg-neutral-200 disabled:text-gray-400 disabled:active:scale-100"
                >
                  {!isPurchasable(p)
                    ? 'Out of stock'
                    : missingVariationTypes(p).length > 0 ? 'Choose option' : 'Buy now'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ================================================================
     SHOP GRID
     ================================================================ */
  return (
    <div className="bg-brand-bg min-h-screen pt-36 pb-28">
      {expandedImageUrl && (
        <div className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center p-4 backdrop-blur-sm cursor-zoom-out" onClick={() => setExpandedImageUrl(null)}>
          <img src={expandedImageUrl} className="max-w-full max-h-full object-contain animate-in zoom-in duration-300" alt="Expanded view" />
          <button onClick={() => setExpandedImageUrl(null)} aria-label="Close image" className="absolute top-6 right-6 w-12 h-12 bg-white/10 rounded-full flex items-center justify-center text-white hover:bg-white/20 transition-all">
            <X size={24} />
          </button>
        </div>
      )}

      <div className="px-6 max-w-7xl mx-auto">
        {/* GROUP BUYS — running campaigns get the top slot so people can reserve */}
        <GroupBuyPoster campaigns={groupCampaigns} />

        {/* FEATURED CAROUSEL — auto-rotating promo of featured products */}
        {(() => {
          const featured = products.filter(p => p.isFeatured);
          return featured.length > 0 ? <FeaturedCarousel products={featured} onOpen={openProduct} /> : null;
        })()}

        {/* HEADER */}
        <Reveal>
          <div className="mb-10 max-w-2xl">
            <p className="eyebrow text-[#3D8593] mb-4">The Marketplace</p>
            <h1 className="text-4xl md:text-6xl font-bold tracking-tighter mb-5 leading-[1.02]">
              Shop <span className="heading-accent italic font-light text-[#3D8593]">verified imports.</span>
            </h1>
            <p className="text-gray-500 font-light">
              Every item sourced, inspected and priced in KES — CBD pickup or doorstep delivery anywhere in Kenya.
            </p>
          </div>
        </Reveal>

        {/* SEARCH + CATEGORY FILTERS */}
        <div className="flex flex-col lg:flex-row lg:items-center gap-4 mb-4">
          <div className="relative w-full lg:max-w-sm">
            <MagnifyingGlass size={18} className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
            <input
              type="search"
              placeholder="Search products…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search products"
              className="w-full h-13 md:h-14 bg-white border border-gray-200 rounded-full pl-12 pr-6 text-sm font-medium focus:border-[#3D8593] transition-colors shadow-sm"
            />
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1" role="tablist" aria-label="Product categories">
            {categories.map((c) => (
              <button
                key={c}
                role="tab"
                aria-selected={selectedCategory === c}
                onClick={() => setSelectedCategory(c)}
                className={`shrink-0 px-6 py-3 rounded-full text-[11px] font-black uppercase tracking-widest transition-all ${selectedCategory === c
                  ? 'bg-[#0f1a1c] text-white shadow-lg'
                  : 'bg-white text-gray-500 border border-gray-200 hover:border-[#3D8593] hover:text-[#3D8593]'
                  }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        {/* WHAT'S ON THE SHELF — the split that matters most to a buyer, so it
            gets its own row rather than hiding among the category chips. */}
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 mb-4" role="tablist" aria-label="Availability">
          {([
            { id: 'all' as const, label: 'Everything', count: filteredProducts.length },
            { id: 'ready' as const, label: 'Available now', count: shelves.ready.length },
            { id: 'import' as const, label: 'Import on order', count: shelves.toOrder.length },
          ]).map(t => (
            <button
              key={t.id}
              role="tab"
              aria-selected={stockFilter === t.id}
              onClick={() => setStockFilter(t.id)}
              className={`shrink-0 px-5 py-2.5 rounded-full text-[11px] font-black uppercase tracking-widest transition-all flex items-center gap-2 ${stockFilter === t.id
                ? 'bg-[#3D8593] text-white shadow-lg'
                : 'bg-white text-gray-500 border border-gray-200 hover:border-[#3D8593] hover:text-[#3D8593]'
                }`}
            >
              {t.id === 'ready' && (
                <span className={`w-1.5 h-1.5 rounded-full ${stockFilter === t.id ? 'bg-white' : 'bg-emerald-500'}`} aria-hidden="true" />
              )}
              {t.label}
              <span className={stockFilter === t.id ? 'text-white/70' : 'text-gray-300'}>{t.count}</span>
            </button>
          ))}
        </div>

        {/* RESULT COUNT */}
        <div className="flex justify-between items-center mb-8">
          <p className="text-xs text-gray-400 font-bold uppercase tracking-widest">
            {filteredProducts.length} {filteredProducts.length === 1 ? 'item' : 'items'}
            {searchQuery && <> for “{searchQuery}”</>}
          </p>
          {(searchQuery || selectedCategory !== 'All' || stockFilter !== 'all') && (
            <button
              onClick={() => { setSearchQuery(''); setSelectedCategory('All'); setStockFilter('all'); }}
              className="text-[10px] font-black uppercase tracking-widest text-[#FF9900] hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>

        {/* GRID */}
        {filteredProducts.length > 0 ? (
          (() => {
            const card = (p: Product, i: number) => (
              <Reveal key={p.id} delay={(i % 4) * 90}>
                <article
                  onClick={() => openProduct(p.id)}
                  className="group h-full bg-white rounded-[1.75rem] border border-gray-100 overflow-hidden cursor-pointer hover:-translate-y-1.5 hover:shadow-2xl hover:shadow-teal-900/10 hover:border-[#3D8593]/25 transition-all duration-500 flex flex-col"
                >
                  <div className="relative aspect-square overflow-hidden bg-neutral-50">
                    <SafeImage
                      src={p.imageUrls[0]}
                      className="w-full h-full object-cover group-hover:scale-[1.06] transition-transform duration-700"
                      alt={p.name}
                    />

                    {/* Availability badge */}
                    <div className={`absolute top-3 left-3 md:top-4 md:left-4 px-3 py-1.5 rounded-full text-[8px] md:text-[9px] font-black uppercase tracking-[0.15em] backdrop-blur-md ${p.availability === Availability.IMPORT ? 'bg-[#3D8593]/95 text-white' :
                      effectiveStock(p) === 0 ? 'bg-red-500/90 text-white' :
                        'bg-white/90 text-gray-900'
                      }`}>
                      {p.availability === Availability.IMPORT ? 'On Order' : publicStockLabel(effectiveStock(p))}
                    </div>

                    {/* Sale badge */}
                    {p.discountPriceKES && (
                      <div className="absolute top-3 right-3 md:top-4 md:right-4 px-3 py-1.5 rounded-full text-[8px] md:text-[9px] font-black uppercase tracking-[0.15em] bg-[#FF9900] text-white shadow-lg">
                        Sale
                      </div>
                    )}

                    {/* Share — appears on hover (always visible on touch) */}
                    <button
                      onClick={(e) => handleShare(e, p)}
                      aria-label={`Share ${p.name}`}
                      className="absolute bottom-3 right-3 md:bottom-4 md:right-4 w-9 h-9 bg-white/90 backdrop-blur-md rounded-full flex items-center justify-center shadow-md hover:bg-[#3D8593] hover:text-white transition-all md:opacity-0 md:group-hover:opacity-100"
                    >
                      {copiedId === p.id ? <Check size={15} weight="bold" className="text-emerald-500" /> : <ShareNetwork size={15} />}
                    </button>
                  </div>

                  <div className="p-4 md:p-5 flex flex-col flex-1">
                    <p className="text-[9px] font-black uppercase tracking-[0.2em] text-gray-300 mb-1.5">{p.category}</p>
                    <h3 className="text-sm md:text-base font-bold text-gray-900 leading-snug mb-3 line-clamp-2">{p.name}</h3>
                    {(() => {
                      // Accessories are excluded, so a pegboard never advertises
                      // itself "from" the price of its container.
                      const pv = (p.variations || []).filter(v => (v.priceKES || 0) > 0 && !isAccessory(v));
                      const cardPrice = fromPriceOf(p);
                      return (
                    <div className="mt-auto flex items-end justify-between gap-2">
                      <div>
                        <span className="block text-sm md:text-lg font-black text-gray-900 tracking-tight">
                          {pv.length ? <span className="text-[10px] font-bold text-gray-400 uppercase mr-1">From</span> : null}
                          KES {cardPrice.toLocaleString()}
                        </span>
                        {!pv.length && p.discountPriceKES && (
                          <span className="text-[10px] md:text-xs text-gray-400 line-through">KES {p.priceKES.toLocaleString()}</span>
                        )}
                      </div>
                      <span
                        aria-hidden="true"
                        className="w-9 h-9 md:w-10 md:h-10 rounded-full border border-gray-200 flex items-center justify-center text-gray-400 group-hover:bg-[#FF9900] group-hover:border-[#FF9900] group-hover:text-white transition-all shrink-0"
                      >
                        <ArrowUpRight size={16} weight="bold" />
                      </span>
                    </div>
                      );
                    })()}
                  </div>
                </article>
              </Reveal>
            );

            const shelf = (
              key: string,
              title: string,
              blurb: string,
              list: Product[],
              tone: string,
              muted = false,
            ) => list.length === 0 ? null : (
              <section key={key} className={muted ? 'opacity-70' : undefined}>
                {/* Only worth a heading when more than one shelf is on screen —
                    a single filtered list already says what it is. */}
                {stockFilter === 'all' && (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-4">
                    <h2 className="text-lg md:text-xl font-bold tracking-tight text-gray-900">{title}</h2>
                    <span className={`px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest ${tone}`}>
                      {list.length} {list.length === 1 ? 'item' : 'items'}
                    </span>
                    <p className="text-xs text-gray-400 font-light w-full md:w-auto">{blurb}</p>
                  </div>
                )}
                <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-6">
                  {list.map(card)}
                </div>
              </section>
            );

            return (
              <div className="space-y-12">
                {(stockFilter === 'all' || stockFilter === 'ready') &&
                  shelf('ready', 'Available now', 'In Nairobi — pay and collect or have it delivered today.',
                    shelves.ready, 'bg-emerald-50 text-emerald-600')}

                {(stockFilter === 'all' || stockFilter === 'import') &&
                  shelf('import', 'We can import this for you', 'Sourced to order — about 2–3 weeks by air.',
                    shelves.toOrder, 'bg-teal-50 text-[#3D8593]')}

                {/* Sold out goes last on purpose: still findable, so people can
                    ask to be told when it's back, but never in front of the
                    things that can actually be bought today. */}
                {stockFilter === 'all' &&
                  shelf('gone', 'Sold out for now', 'Ask to be notified and you\'ll hear the moment it lands.',
                    shelves.gone, 'bg-neutral-100 text-gray-400', true)}

                {/* The filter can empty a shelf the search alone did not. */}
                {((stockFilter === 'ready' && !shelves.ready.length) ||
                  (stockFilter === 'import' && !shelves.toOrder.length)) && (
                  <div className="py-16 text-center">
                    <Package size={40} weight="duotone" className="text-gray-300 mx-auto mb-5" />
                    <p className="text-gray-500 font-light mb-6">
                      {stockFilter === 'ready'
                        ? 'Nothing here is in Nairobi right now.'
                        : 'Nothing here is import-only — it\'s all in stock.'}
                    </p>
                    <button
                      onClick={() => setStockFilter('all')}
                      className="text-[10px] font-black uppercase tracking-widest text-[#FF9900] hover:underline"
                    >
                      Show everything
                    </button>
                  </div>
                )}
              </div>
            );
          })()
        ) : (
          <div className="py-24 text-center">
            <Package size={48} weight="duotone" className="text-gray-300 mx-auto mb-6" />
            <h3 className="text-xl font-bold text-gray-900 mb-2">Nothing matches that search</h3>
            <p className="text-gray-500 font-light mb-8">Can't find what you need? I can source it for you.</p>
            <a
              href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(`Hi LegitGrinder! I'm looking for: ${searchQuery}. Can you source it for me?`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-3 bg-[#0f1a1c] text-white px-10 py-4 rounded-full font-black uppercase text-[11px] tracking-widest hover:bg-[#3D8593] transition-colors"
            >
              <WhatsappLogo size={18} weight="fill" /> Request a Sourcing Quote
            </a>
          </div>
        )}
      </div>
    </div>
  );
};

export default Shop;
