"use client";

import { useEffect, useState, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { useAuth, formatCurrency } from '@/lib/useAuth';
import { receiptNumber } from '@/lib/format';
import { api, Product, API_URL } from '@/lib/api'; // Import API_URL
import { printerService, PrinterService } from '@/lib/printer-service';
import { DataService } from '@/lib/db-service';
import { Customer, db } from '@/lib/db';
import OpenTillModal from '@/components/tills/OpenTillModal';
import CloseTillModal from '@/components/tills/CloseTillModal';
import { useDebounce } from '@/hooks/useDebounce';
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner';
import { Package, AlertCircle, Award, User, Phone, Banknote, CreditCard, Landmark, Scissors, X, PauseCircle, PlayCircle, Trash2, Keyboard, Wifi, WifiOff } from 'lucide-react';
import ReceiptTemplate from '@/components/pos/ReceiptTemplate';
import { TillReport } from '@/components/tills/TillReport';
import { confirmDialog } from '@/lib/dialog';

interface CartItem extends Product {
    cartQty: number;
}

interface ParkedTicket {
    id: string;
    label: string;
    parkedAt: Date;
    cart: CartItem[];
    selectedCustomer: Customer | null;
    appliedDiscount: {
        id?: string,
        name: string,
        type: 'PERCENTAGE' | 'FIXED' | 'MANUAL',
        value: number,
        targetType?: 'ALL' | 'PRODUCT' | 'CATEGORY',
        targetValues?: string[]
    } | null;
    usePoints: boolean;
    pointsToRedeem: number;
}

interface DiscountLike {
    id?: string;
    name: string;
    type: 'PERCENTAGE' | 'FIXED' | 'MANUAL';
    value: number;
    targetType?: 'ALL' | 'PRODUCT' | 'CATEGORY';
    targetValues?: string[];
}

/**
 * Subtotal of the cart lines a discount is allowed to touch.
 *
 * Category targets are matched by NAME only, exactly as SalesService does when
 * it prices the sale server-side. Matching on the category id here as well
 * would let the till display a reduction the server then refuses to apply, so
 * the customer would be charged more than the screen shows.
 *
 * Shared by the totals calculation and the auto-apply selector so the discount
 * that gets chosen and the discount that gets displayed can never diverge.
 */
function eligibleSubtotalFor(cart: CartItem[], discount: Pick<DiscountLike, 'targetType' | 'targetValues'>) {
    if (!discount.targetType || discount.targetType === 'ALL') {
        return cart.reduce((sum, item) => sum + Number(item.price) * item.cartQty, 0);
    }

    return cart.reduce((sum, item) => {
        let isEligible = false;
        if (discount.targetType === 'PRODUCT') {
            isEligible = !!discount.targetValues?.includes(item.id);
        } else if (discount.targetType === 'CATEGORY') {
            const categoryName = (item.category as any)?.name;
            isEligible = !!categoryName && !!discount.targetValues?.includes(categoryName);
        }
        return isEligible ? sum + Number(item.price) * item.cartQty : sum;
    }, 0);
}

/** Currency amount a discount would take off the current cart. */
function reductionFor(cart: CartItem[], discount: DiscountLike) {
    const eligible = eligibleSubtotalFor(cart, discount);
    if (eligible <= 0) return 0;
    return discount.type === 'PERCENTAGE'
        ? eligible * (Number(discount.value) / 100)
        : Math.min(Number(discount.value), eligible);
}


export default function POSPage() {
    const { user, token, logout, isHydrated, selectedStoreId, hasPermission } = useAuth();
    const router = useRouter();

    const [products, setProducts] = useState<Product[]>([]);
    const [cart, setCart] = useState<CartItem[]>([]);
    const [search, setSearch] = useState('');
    const debouncedSearch = useDebounce(search, 500);
    const [categories, setCategories] = useState<{ id: string, name: string }[]>([]);
    const [selectedCategory, setSelectedCategory] = useState<string>('');
    const [loading, setLoading] = useState(true);
    const [loadingMoreProducts, setLoadingMoreProducts] = useState(false);
    const [hasMoreProducts, setHasMoreProducts] = useState(true);

    // Till Session State
    const [activeSession, setActiveSession] = useState<any>(null);
    const [isTillModalOpen, setIsTillModalOpen] = useState(false);
    const [checkingSession, setCheckingSession] = useState(true);
    const [closeTillModalOpen, setCloseTillModalOpen] = useState(false);
    const [reportSessionId, setReportSessionId] = useState<string | null>(null);

    const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
    const [tendered, setTendered] = useState<string>('');
    const [lastSale, setLastSale] = useState<{
        items: CartItem[],
        total: number,
        subtotal?: number,
        discountTotal?: number,
        discount?: number,
        taxTotal?: number,
        tax?: number,
        tendered: number,
        change: number,
        date: Date,
        id?: string,
        customerName?: string,
        payments?: { method: string, amount: number }[]
    } | null>(null);
    const [receiptModalOpen, setReceiptModalOpen] = useState(false);

    const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'CASH' | 'CARD' | 'BANK_TRANSFER'>('CASH');
    const [printerConnected, setPrinterConnected] = useState(false);

    // Split Payment State
    const [splitPayments, setSplitPayments] = useState<{ id: string, method: string, amount: number }[]>([]);
    const [splitModalOpen, setSplitModalOpen] = useState(false);
    const [splitAmount, setSplitAmount] = useState<string>(''); // Manual Input State

    // Taxes and Discounts
    const [taxes, setTaxes] = useState<any[]>([]);
    const [discounts, setDiscounts] = useState<any[]>([]);
    const [appliedDiscount, setAppliedDiscount] = useState<{
        id?: string,
        name: string,
        type: 'PERCENTAGE' | 'FIXED' | 'MANUAL',
        value: number,
        targetType?: 'ALL' | 'PRODUCT' | 'CATEGORY',
        targetValues?: string[]
    } | null>(null);
    // Whether the current discount was chosen automatically rather than by the
    // cashier. A cashier's own choice always outranks the automatic one.
    const [discountIsAuto, setDiscountIsAuto] = useState(false);
    // Set when the cashier deliberately removes a discount, so the automatic
    // selector does not immediately put it back. Cleared when the cart empties.
    const [autoDiscountDismissed, setAutoDiscountDismissed] = useState(false);
    const [discountModalOpen, setDiscountModalOpen] = useState(false);
    const [manualDiscountInput, setManualDiscountInput] = useState('');
    const [manualDiscountType, setManualDiscountType] = useState<'FIXED' | 'PERCENTAGE'>('FIXED');
    const [supervisorMode, setSupervisorMode] = useState(false);
    const [supervisorCreds, setSupervisorCreds] = useState({ email: '', password: '' });
    const [verifyingSupervisor, setVerifyingSupervisor] = useState(false);


    // Receipt Extended Data
    const [lastSaleExt, setLastSaleExt] = useState<{ subtotal: number, tax: number, discount: number } | null>(null);

    // CRM State
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
    const [customerSearch, setCustomerSearch] = useState('');
    const [activeTab, setActiveTab] = useState<'products' | 'customers'>('products');
    const [loadingMoreCustomers, setLoadingMoreCustomers] = useState(false);
    const [hasMoreCustomers, setHasMoreCustomers] = useState(true);

    // Loyalty State
    const [pointsToRedeem, setPointsToRedeem] = useState<number>(0);
    const [usePoints, setUsePoints] = useState(false);

    // Auto-Scroll State
    const cartEndRef = useRef<HTMLDivElement>(null);
    const prevCartLength = useRef(0);

    // Keyboard Shortcuts
    const searchInputRef = useRef<HTMLInputElement>(null);
    const tenderedInputRef = useRef<HTMLInputElement>(null);
    // The amount field starts at the total and follows it (e.g. when points
    // are redeemed) until the cashier types their own figure.
    const [tenderedTouched, setTenderedTouched] = useState(false);
    const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);

    // Effect: Auto-scroll to bottom only when NEW items are added
    useEffect(() => {
        if (cart.length > prevCartLength.current) {
            cartEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
        prevCartLength.current = cart.length;
    }, [cart.length]);

    useBarcodeScanner((barcode) => {

        const match = products.find(p =>
            p.sku === barcode ||
            p.barcode === barcode ||
            p.id === barcode
        );

        if (match) {
            addToCart(match);
            if (search === barcode) {
                setSearch('');
            }
        } else {
            toast.error(`Product not found: ${barcode}`);
        }
    });

    useEffect(() => {
        if (!isHydrated) return;

        if (!token) {
            router.push('/login');
        } else {
            // Context Change: Reset Cart to prevent leakage
            setCart([]);
            setAppliedDiscount(null);
            setDiscountIsAuto(false);
            setAutoDiscountDismissed(false);
            setSelectedCustomer(null);
            // Parked tickets hold product IDs from the previous store context —
            // resuming them across stores must never be possible. They are no
            // longer discarded outright: each store's tickets are stored under
            // their own key and reloaded by the effect watching
            // parkedStorageKey, so switching store swaps which set is visible
            // rather than destroying work at the counter.
            setParkedPanelOpen(false);

            // Need to wait for selectedStoreId to be ready? It comes from useAuth which hydrates.
            // If selectedStoreId changes, we reload.
            loadProducts(true);
            loadCustomers(true);
            loadTaxesAndDiscounts();
            loadCategories();
            checkTillSession();
        }
    }, [token, router, isHydrated, selectedStoreId]);

    // Search / Category Filter Effect
    useEffect(() => {
        if (isHydrated && token) {
            loadProducts(true);
        }
    }, [debouncedSearch, selectedCategory]);

    const checkTillSession = async () => {
        // If Admin is using POS, `req.user.storeId` is null.
        // I need to update TillsController to support query param `storeId` for getActiveSession too?
        // OR rely on POS passing it?
        // Let's assume for now we just load data.
        try {
            const session = await api.tills.getActiveSession(selectedStoreId || undefined);
            // ...
            if (session && session.status === 'OPEN') {
                // Check if session belongs to selected store
                if (selectedStoreId && session.till?.storeId && session.till.storeId !== selectedStoreId) {
                    toast.error(`Warning: You have an active till session in another store. You cannot open a new one here until you close it.`);
                    setActiveSession(null); // Don't attach remote session
                } else {
                    setActiveSession(session);
                    setIsTillModalOpen(false);
                }
            } else {
                setActiveSession(null);
                setIsTillModalOpen(true);
            }
        } catch (e) {
            // ... 
            console.error('Failed to check till session', e);
            setIsTillModalOpen(true);
        } finally {
            setCheckingSession(false);
        }
    };


    const loadTaxesAndDiscounts = async () => {
        try {
            const [t, d] = await Promise.all([
                api.taxes.list(),
                api.discounts.list(selectedStoreId || undefined)
            ]);
            setTaxes(t || []);

            // Hide discounts outside their validity window. SalesService checks
            // startDate/endDate when pricing the sale and silently ignores a
            // discount that has expired or not started, so offering it here
            // would show the cashier a reduction the customer never receives.
            const now = Date.now();
            setDiscounts((d || []).filter((disc: any) => {
                const startsOk = !disc.startDate || new Date(disc.startDate).getTime() <= now;
                const endsOk = !disc.endDate || new Date(disc.endDate).getTime() >= now;
                return startsOk && endsOk;
            }));
        } catch (e) { console.error('Failed active taxes/discounts', e); }
    };

    const loadCustomers = async (reset = false) => {
        if (!reset) setLoadingMoreCustomers(true);
        const skip = reset ? 0 : customers.length;
        const { data, total } = await DataService.getCustomers(skip, 50, selectedStoreId || undefined);

        if (reset) setCustomers(data);
        else setCustomers(prev => [...prev, ...data]);

        setHasMoreCustomers(data.length > 0 && (reset ? data.length : customers.length + data.length) < total);

        setLoadingMoreCustomers(false);
    };

    const loadCategories = async () => {
        try {
            const cats = await api.categories.list();
            setCategories(Array.isArray(cats) ? cats : []);
        } catch (e) {
            console.error('Failed to load categories', e);
        }
    };

    const loadProducts = async (reset = false) => {
        try {
            if (reset) setLoading(true);
            else setLoadingMoreProducts(true);

            const skip = reset ? 0 : products.length;
            const { data, total } = await DataService.getProducts(skip, 50, { search: debouncedSearch, category: selectedCategory || undefined }, selectedStoreId || undefined);

            if (reset) setProducts(data);
            else setProducts(prev => [...prev, ...data]);

            setHasMoreProducts(data.length > 0 && (reset ? data.length : products.length + data.length) < total);

        } catch (error) {
            console.error('Failed to load products', error);
        } finally {
            setLoading(false);
            setLoadingMoreProducts(false);
        }
    };

    const addToCart = (product: Product) => {
        const stock = product.inventory?.reduce((acc, curr) => acc + curr.quantity, 0) || 0;

        setCart(prev => {
            const existing = prev.find(p => p.id === product.id);
            const currentQty = existing ? existing.cartQty : 0;

            if (currentQty + 1 > stock) {
                toast.error(`Insufficient stock. Only ${stock} unit(s) available.`);
                return prev;
            }

            if (existing) {
                return prev.map(p => p.id === product.id ? { ...p, cartQty: p.cartQty + 1 } : p);
            }
            return [...prev, { ...product, cartQty: 1 }];
        });
    };

    const removeFromCart = (productId: string) => {
        setCart(prev => prev.filter(p => p.id !== productId));
    };

    // Hold / Park Sale.
    //
    // Parked tickets survive navigation and browser restarts via localStorage —
    // a parked ticket is a real customer waiting at the counter, so losing it by
    // stepping into another screen is not acceptable. Nothing is sent to the
    // server until the ticket is resumed and actually checked out.
    //
    // Storage is keyed per tenant *and* store: a ticket holds product ids from
    // one store's catalogue and must never be resumable under another store.
    const [parkedTickets, setParkedTickets] = useState<ParkedTicket[]>([]);
    const [parkedPanelOpen, setParkedPanelOpen] = useState(false);
    // Which storage key the in-memory tickets were loaded from. Persisting is
    // gated on this matching the current key, so the initial empty state can
    // never overwrite stored tickets before they have been read back.
    const [parkedLoadedKey, setParkedLoadedKey] = useState<string | null>(null);

    const parkedStorageKey = useMemo(
        () => (user?.tenantId ? `pos-parked:${user.tenantId}:${selectedStoreId || 'global'}` : null),
        [user?.tenantId, selectedStoreId]
    );

    // Load tickets for the current tenant/store context.
    useEffect(() => {
        if (!parkedStorageKey) return;

        let restored: ParkedTicket[] = [];
        try {
            const raw = localStorage.getItem(parkedStorageKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    // parkedAt round-trips through JSON as a string.
                    restored = parsed
                        .filter(t => t && Array.isArray(t.cart) && t.cart.length > 0)
                        .map(t => {
                            const parkedAt = new Date(t.parkedAt);
                            return {
                                ...t,
                                parkedAt: isNaN(parkedAt.getTime()) ? new Date() : parkedAt,
                            };
                        });
                }
            }
        } catch (e) {
            // Corrupt or unavailable storage (private browsing, quota) must not
            // take the till down — fall back to no parked tickets.
            console.error('[POS] Could not read parked sales', e);
        }

        setParkedTickets(restored);
        setParkedLoadedKey(parkedStorageKey);
    }, [parkedStorageKey]);

    // Persist on every change, but only once this context has been loaded.
    useEffect(() => {
        if (!parkedStorageKey || parkedLoadedKey !== parkedStorageKey) return;
        try {
            localStorage.setItem(parkedStorageKey, JSON.stringify(parkedTickets));
        } catch (e) {
            console.error('[POS] Could not save parked sales', e);
            toast.error('Parked sales could not be saved to this device.');
        }
    }, [parkedTickets, parkedStorageKey, parkedLoadedKey]);

    const parkSale = () => {
        if (cart.length === 0) {
            toast.error('Cart is empty — nothing to park.');
            return;
        }
        // Guard the storage quota without ever silently dropping a ticket.
        if (parkedTickets.length >= 50) {
            toast.error('You have 50 parked sales. Resume or discard some before parking more.');
            return;
        }
        const ticket: ParkedTicket = {
            id: crypto.randomUUID(),
            label: selectedCustomer ? selectedCustomer.name : `Ticket ${parkedTickets.length + 1}`,
            parkedAt: new Date(),
            cart,
            selectedCustomer,
            appliedDiscount,
            usePoints,
            pointsToRedeem,
        };
        setParkedTickets(prev => [...prev, ticket]);
        setCart([]);
        setAppliedDiscount(null);
        setDiscountIsAuto(false);
        setAutoDiscountDismissed(false);
        setSelectedCustomer(null);
        setUsePoints(false);
        setPointsToRedeem(0);
        toast.success('Sale parked. Resume it anytime from Parked Sales.');
    };

    const resumeTicket = (id: string) => {
        if (cart.length > 0) {
            toast.error('Park or complete the current sale before resuming another.');
            return;
        }
        const ticket = parkedTickets.find(t => t.id === id);
        if (!ticket) return;
        setCart(ticket.cart);
        setSelectedCustomer(ticket.selectedCustomer);
        setAppliedDiscount(ticket.appliedDiscount);
        // Restore the ticket exactly as it was parked: treating its discount as
        // a cashier choice stops the automatic selector from silently repricing
        // a sale the customer has already been quoted.
        setDiscountIsAuto(false);
        setAutoDiscountDismissed(!ticket.appliedDiscount);
        setUsePoints(ticket.usePoints);
        setPointsToRedeem(ticket.pointsToRedeem);
        setParkedTickets(prev => prev.filter(t => t.id !== id));
        setParkedPanelOpen(false);
    };

    const discardTicket = async (id: string) => {
        const ok = await confirmDialog({
            title: 'Discard parked sale?',
            message: 'This removes the parked cart. This cannot be undone.',
            destructive: true,
            confirmLabel: 'Discard',
        });
        if (!ok) return;
        setParkedTickets(prev => prev.filter(t => t.id !== id));
    };

    // Keyboard shortcuts — mouse-and-keyboard counter workflow, layered on top
    // of the barcode-scanner keystroke listener without conflicting with it.
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const isTyping = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

            if (e.key === 'Escape') {
                if (shortcutsHelpOpen) { setShortcutsHelpOpen(false); return; }
                if (parkedPanelOpen) { setParkedPanelOpen(false); return; }
                if (receiptModalOpen) { setReceiptModalOpen(false); return; }
                if (splitModalOpen) { setSplitModalOpen(false); return; }
                if (checkoutModalOpen) { setCheckoutModalOpen(false); return; }
                if (discountModalOpen) {
                    setDiscountModalOpen(false);
                    setSupervisorMode(false);
                    setManualDiscountInput('');
                    setSupervisorCreds({ email: '', password: '' });
                    return;
                }
                return;
            }

            if (isTyping) return; // Let '/', '?', etc. pass through into normal typing

            if (e.key === '/') {
                e.preventDefault();
                setActiveTab('products');
                searchInputRef.current?.focus();
            } else if (e.key === 'F2') {
                e.preventDefault();
                if (cart.length > 0 && !checkoutModalOpen) {
                    setCheckoutModalOpen(true);
                    setSelectedPaymentMethod('CASH');
                }
            } else if (e.key === 'F4') {
                e.preventDefault();
                if (cart.length > 0 && !checkoutModalOpen) setDiscountModalOpen(true);
            } else if (e.key === '?') {
                e.preventDefault();
                setShortcutsHelpOpen(o => !o);
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [cart.length, checkoutModalOpen, splitModalOpen, discountModalOpen, receiptModalOpen, parkedPanelOpen, shortcutsHelpOpen]);

    const updateQty = (productId: string, delta: number) => {
        setCart(prev => prev.map(p => {
            if (p.id === productId) {
                if (delta > 0) {
                    const stock = p.inventory?.reduce((acc, curr) => acc + curr.quantity, 0) || 0;
                    if (p.cartQty + delta > stock) {
                        toast.error(`Cannot add more. Max stock is ${stock}.`);
                        return p;
                    }
                }
                const newQty = Math.max(1, p.cartQty + delta);
                return { ...p, cartQty: newQty };
            }
            return p;
        }));
    };

    // Helper: Calculation (Memoized for Speed)
    const { subtotal, discountAmount, taxAmount, cartTotal, discountMatchesNothing, payableBeforePoints } = useMemo(() => {
        const sub = cart.reduce((sum, item) => sum + (Number(item.price) * item.cartQty), 0);
        let disc = 0;
        // True when a targeted discount is applied but nothing in the cart
        // qualifies — otherwise the discount just silently does nothing.
        let matchesNothing = false;

        if (appliedDiscount) {
            const eligibleSubtotal = eligibleSubtotalFor(cart, appliedDiscount);
            disc = reductionFor(cart, appliedDiscount);

            matchesNothing =
                appliedDiscount.targetType !== undefined &&
                appliedDiscount.targetType !== 'ALL' &&
                cart.length > 0 &&
                eligibleSubtotal === 0;
        }

        // What's left to pay after other discounts — the most points can cover.
        const beforePoints = Math.max(0, sub - disc);

        // Loyalty Discount (the server caps redemption the same way)
        if (usePoints && pointsToRedeem > 0) {
            const rate = Number(user?.tenant?.loyaltyRedeemRate) || 0.10;
            disc += Math.min(pointsToRedeem * rate, beforePoints);
        }

        if (disc > sub) disc = sub;

        const taxable = sub - disc;
        const totalRate = taxes.reduce((sum, t) => sum + Number(t.rate), 0);
        const tax = taxable * totalRate;
        const total = taxable + tax;

        return {
            subtotal: sub,
            discountAmount: disc,
            taxAmount: tax,
            cartTotal: total,
            discountMatchesNothing: matchesNothing,
            payableBeforePoints: beforePoints,
        };
    }, [cart, appliedDiscount, taxes, usePoints, pointsToRedeem, user?.tenant?.loyaltyRedeemRate]);

    // Prefill the amount with the total each time the payment step opens, and
    // select it so Enter accepts it and typing replaces it.
    useEffect(() => {
        if (!checkoutModalOpen) return;
        setTenderedTouched(false);
        const t = setTimeout(() => tenderedInputRef.current?.select(), 0);
        return () => clearTimeout(t);
    }, [checkoutModalOpen]);

    useEffect(() => {
        if (checkoutModalOpen && !tenderedTouched) setTendered(cartTotal.toFixed(2));
    }, [checkoutModalOpen, tenderedTouched, cartTotal]);

    // Automatically apply the best-value discount configured in Settings.
    //
    // Discounts set up in the back office are meant to just happen — the picker
    // is for ad-hoc reductions the cashier enters by hand. The server re-resolves
    // and re-applies whichever discount is sent with the sale, so choosing one
    // here only decides what is offered; it never sets the final price.
    useEffect(() => {
        if (cart.length === 0) {
            // New/empty sale: drop an automatic discount and re-arm the selector.
            if (discountIsAuto) {
                setAppliedDiscount(null);
                setDiscountIsAuto(false);
            }
            if (autoDiscountDismissed) setAutoDiscountDismissed(false);
            return;
        }

        // Never override the cashier: neither a hand-entered discount nor one
        // they picked themselves, nor a removal they made on purpose.
        if (appliedDiscount && !discountIsAuto) return;
        if (autoDiscountDismissed) return;

        let best: DiscountLike | null = null;
        let bestReduction = 0;

        for (const d of discounts) {
            const candidate: DiscountLike = {
                id: d.id,
                name: d.name,
                type: d.type,
                value: Number(d.value),
                targetType: d.targetType,
                targetValues: d.targetValues,
            };
            // Where several discounts qualify, the customer gets the best one.
            const reduction = reductionFor(cart, candidate);
            if (reduction > bestReduction) {
                bestReduction = reduction;
                best = candidate;
            }
        }

        if (best) {
            if (!appliedDiscount || appliedDiscount.id !== best.id) {
                setAppliedDiscount(best);
                setDiscountIsAuto(true);
            }
        } else if (discountIsAuto) {
            // The qualifying item was removed from the cart.
            setAppliedDiscount(null);
            setDiscountIsAuto(false);
        }
    }, [cart, discounts, appliedDiscount, discountIsAuto, autoDiscountDismissed]);

    const taxableAmount = subtotal - discountAmount;
    const totalTaxRate = taxes.reduce((sum, t) => sum + Number(t.rate), 0);

    // Auto-fill split amount when remaining changes
    useEffect(() => {
        if (splitModalOpen) {
            const paid = splitPayments.reduce((s, p) => s + p.amount, 0);
            const remaining = Math.max(0, cartTotal - paid);
            setSplitAmount(remaining.toFixed(2));
        }
    }, [splitModalOpen, splitPayments, cartTotal]);

    const [isProcessingCheckout, setIsProcessingCheckout] = useState(false);

    // ... (rest of component)

    const handleCheckout = async () => {
        if (isProcessingCheckout) return;
        if (!activeSession) {
            toast.error('Please open a till session first.');
            setIsTillModalOpen(true);
            return;
        }
        if (cart.length === 0) return;

        setIsProcessingCheckout(true);
        const tenderedVal = parseFloat(tendered) || 0;
        const change = tenderedVal ? Math.max(0, Math.round((tenderedVal - cartTotal) * 100) / 100) : 0;

        try {
            const isSplit = splitPayments.length > 0;
            const result = await DataService.saveSale({
                items: cart.map(i => ({ productId: i.id, quantity: i.cartQty })),
                paymentMethod: isSplit ? 'SPLIT' : selectedPaymentMethod,
                payments: isSplit ? splitPayments : [{ method: selectedPaymentMethod, amount: tenderedVal || cartTotal }],
                total: cartTotal,
                customerId: selectedCustomer?.id,
                tillSessionId: activeSession?.id,
                redeemPoints: usePoints ? pointsToRedeem : 0,
                loyaltyDiscountAmount: usePoints ? Math.min(pointsToRedeem * (Number(user?.tenant?.loyaltyRedeemRate) || 0.10), payableBeforePoints) : 0,
                storeId: selectedStoreId || undefined,
                discount: appliedDiscount || undefined
            });

            // Store Sale Info for Receipt
            setLastSale({
                items: [...cart],
                tendered: tenderedVal,
                change: change,
                date: new Date(),
                ...result.data, // Merge ID
                total: Number(cartTotal),
                customerName: selectedCustomer?.name,
                // Balance after this sale, for the receipt's points summary.
                customerPointsBalance: selectedCustomer?.isLoyaltyMember && !result.offline && result.data
                    ? Math.max(0, (selectedCustomer.loyaltyPoints || 0)
                        - (Number(result.data.loyaltyPointsUsed) || 0)
                        + (Number(result.data.loyaltyPointsEarned) || 0))
                    : undefined,
                payments: isSplit ? splitPayments.map(p => ({ method: p.method, amount: p.amount })) : undefined
            });
            setLastSaleExt({ subtotal, tax: taxAmount, discount: discountAmount });

            // The selected customer stays selected after the sale, so bring their
            // points balance up to date — otherwise the next sale offers points
            // they no longer have and the server rejects it.
            if (selectedCustomer) {
                const customerId = selectedCustomer.id;
                const applyBalance = (loyaltyPoints: number) => {
                    setSelectedCustomer(prev => prev?.id === customerId ? { ...prev, loyaltyPoints } : prev);
                    setCustomers(prev => prev.map(c => c.id === customerId ? { ...c, loyaltyPoints } : c));
                };
                if (result.offline) {
                    // Queued sale: the server deducts on sync; mirror only the redemption.
                    if (usePoints && pointsToRedeem > 0) {
                        const rate = Number(user?.tenant?.loyaltyRedeemRate) || 0.10;
                        const pointsUsed = Math.min(pointsToRedeem, Math.ceil(payableBeforePoints / rate - 1e-9));
                        applyBalance(Math.max(0, (selectedCustomer.loyaltyPoints || 0) - pointsUsed));
                    }
                } else {
                    api.customers.get(customerId)
                        .then((fresh: any) => {
                            if (fresh?.loyaltyPoints != null) applyBalance(Number(fresh.loyaltyPoints));
                        })
                        .catch(e => console.error('Failed to refresh customer points', e));
                }
            }

            if (result.offline) {
                toast.loading('Offline Mode: Sale saved to local queue.', { duration: 4000 });
            } else {
                toast.success('Sale completed!');
            }

            // Reset UI
            setCart([]);
            setAppliedDiscount(null);
            setDiscountIsAuto(false);
            setAutoDiscountDismissed(false);
            setTendered('');
            setUsePoints(false);
            setPointsToRedeem(0);
            setCheckoutModalOpen(false);
            setSplitModalOpen(false);
            setSplitPayments([]);
            setSelectedPaymentMethod('CASH'); // Reset to default
            setReceiptModalOpen(true); // Show Receipt
            loadProducts(true);
        } catch (e) {
            console.error(e);
            toast.error('Checkout Failed');
        } finally {
            setIsProcessingCheckout(false);
        }
    };

    // ...



    const handlePrint = async () => {
        if (printerService.isConnected()) {

            try {
                const businessName = user?.tenantName || 'My Store';
                const receipt = PrinterService.createReceipt(
                    businessName,
                    lastSale?.items || [],
                    formatCurrency(lastSale?.total ?? 0, user?.currency, user?.locale),
                    formatCurrency(lastSale?.subtotal ?? 0, user?.currency, user?.locale),
                    ((lastSale?.discountTotal ?? 0) > 0 || (lastSale?.discount ?? 0) > 0) ? formatCurrency((lastSale?.discountTotal ?? lastSale?.discount ?? 0), user?.currency, user?.locale) : undefined,
                    ((lastSale?.taxTotal ?? 0) > 0 || (lastSale?.tax ?? 0) > 0) ? formatCurrency((lastSale?.taxTotal ?? lastSale?.tax ?? 0), user?.currency, user?.locale) : undefined
                );
                await printerService.print(receipt);
            } catch (e) {
                console.error('Thermal print failed', e);
                toast.error('Printer error. Falling back to browser print.');
                window.print();
            }
        } else {
            window.print();
        }
    };


    // Receipt Context: Get ACTUAL store object via API (safer than relying on user object)
    const [activeStore, setActiveStore] = useState<any>(user?.store);

    useEffect(() => {
        if (selectedStoreId) {
            // Fall back to the user's own store only when it IS the selected
            // store; an admin selling at another branch must never get their
            // home branch's address on the receipt.
            const fallback = user?.store?.id === selectedStoreId ? user?.store : null;
            api.stores.list(selectedStoreId).then((res: any) => {
                const match = Array.isArray(res) ? res.find((s: any) => s.id === selectedStoreId) : null;
                setActiveStore(match || fallback);
            }).catch(() => setActiveStore(fallback));
        } else {
            setActiveStore(user?.store);
        }
    }, [selectedStoreId, user?.store]);

    // Verify Store Selection (Global View Lock)
    if (isHydrated && !selectedStoreId) {
        return (
            <div className="h-full w-full flex items-center justify-center bg-gray-50">
                <div className="text-center p-8 bg-white rounded-2xl shadow-lifted max-w-md">
                    <div className="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4 text-gray-400">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-10 w-10" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2-2H7" /></svg>
                    </div>
                    <h2 className="text-2xl font-semibold text-gray-900 mb-2">Select a Store</h2>
                    <p className="text-gray-500 mb-6">POS and Sales features are disabled in Global View. Please select a specific location from the sidebar to continue.</p>
                </div>
            </div>
        )
    }

    if (!user || !isHydrated) return <div className="p-8">Loading POS...</div>;




    const filteredProducts = products;

    const filteredCustomers = customers.filter(c =>
        c.name.toLowerCase().includes(customerSearch.toLowerCase()) ||
        c.phone?.includes(customerSearch) ||
        c.code?.toLowerCase().includes(customerSearch.toLowerCase())
    );

    return (
        <div className="h-full w-full">

            <div className="flex h-full w-full bg-canvas font-sans overflow-x-auto overflow-y-hidden print:hidden">
                {/* CENTER: INVOICE / CART */}
                <div className="flex-1 flex flex-col min-w-[500px] max-w-4xl mx-auto my-6 bg-white rounded-2xl shadow-card border border-gray-100/80 overflow-hidden ml-6 mb-6">
                    {/* Header Card */}
                    <div className="p-8 border-b border-gray-100">
                        <div className="flex justify-between items-start mb-6">
                            <div className="flex items-center gap-4">
                                <div className="w-12 h-12 bg-brand-100 rounded-full flex items-center justify-center text-brand-600">
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                    </svg>
                                </div>
                                <div>
                                    <h1 className="text-2xl font-semibold text-gray-900 tracking-tight">
                                        {selectedCustomer ? selectedCustomer.name : 'Walk-In Customer'}
                                    </h1>
                                    <div className="flex items-center gap-2 text-sm font-medium text-gray-500">
                                        <span>{selectedCustomer ? (selectedCustomer.phone || selectedCustomer.email) : 'General Sales'}</span>
                                        <span className="text-brand-400">•</span>
                                        <span className="text-brand-600 font-semibold">In-Store</span>
                                    </div>
                                </div>
                            </div>
                            <div className="bg-green-100 text-green-700 font-semibold px-3 py-1 rounded text-xs uppercase tracking-wider">
                                New Sale
                            </div>
                        </div>

                        <div className="flex justify-between items-center text-xs font-semibold text-gray-400 bg-gray-50 p-4 rounded-xl border border-gray-100">
                            <div className="flex items-center gap-2">
                                {/* PRINTER CONNECT BUTTON */}
                                <button
                                    onClick={async () => {
                                        if (printerConnected) return;
                                        try {
                                            await printerService.connect();
                                            setPrinterConnected(true);
                                            toast.success('Printer Connected! Silent printing enabled.');
                                        } catch (e: any) {
                                            toast.error('Connection failed: ' + e.message);
                                        }
                                    }}
                                    className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-colors ${printerConnected
                                        ? 'bg-green-100 text-green-700 cursor-default'
                                        : 'bg-brand-50 text-brand-600 hover:bg-brand-100 border border-brand-200'
                                        }`}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
                                    </svg>
                                    {printerConnected ? 'Printer Ready' : 'Connect Printer'}
                                </button>

                                {/* PARKED SALES */}
                                <div className="relative">
                                    <button
                                        onClick={() => setParkedPanelOpen(o => !o)}
                                        className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold transition-colors ${parkedTickets.length > 0
                                            ? 'bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200'
                                            : 'bg-white text-gray-400 hover:bg-gray-100 border border-gray-200'
                                            }`}
                                    >
                                        <PauseCircle className="h-3 w-3" />
                                        Parked Sales{parkedTickets.length > 0 ? ` (${parkedTickets.length})` : ''}
                                    </button>
                                    {parkedPanelOpen && (
                                        <div className="absolute left-0 top-full mt-2 w-72 bg-white rounded-xl shadow-lifted border border-gray-100/80 z-20 overflow-hidden">
                                            <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
                                                <span className="text-xs font-semibold text-gray-600 uppercase tracking-wide">Parked Sales</span>
                                                <button onClick={() => setParkedPanelOpen(false)} className="text-gray-400 hover:text-gray-600"><X className="w-3.5 h-3.5" /></button>
                                            </div>
                                            <div className="max-h-72 overflow-y-auto custom-scrollbar">
                                                {parkedTickets.length === 0 ? (
                                                    <div className="px-4 py-8 text-center text-xs text-gray-400">No parked sales</div>
                                                ) : (
                                                    parkedTickets.map(ticket => {
                                                        const ticketTotal = ticket.cart.reduce((sum, i) => sum + Number(i.price) * i.cartQty, 0);
                                                        return (
                                                            <div key={ticket.id} className="px-4 py-3 border-b border-gray-50 last:border-0 hover:bg-gray-50/70 transition-colors">
                                                                <div className="flex items-center justify-between gap-2 mb-1">
                                                                    <span className="font-semibold text-gray-800 text-sm truncate">{ticket.label}</span>
                                                                    <span className="font-semibold text-gray-900 text-sm shrink-0">{formatCurrency(ticketTotal, user?.currency, user?.locale)}</span>
                                                                </div>
                                                                <div className="flex items-center justify-between gap-2">
                                                                    <span className="text-[10px] text-gray-400">
                                                                        {ticket.cart.reduce((a, b) => a + b.cartQty, 0)} item(s) ·{' '}
                                                                        {/* Tickets now survive restarts, so a bare time would be
                                                                            ambiguous once one is more than a day old. */}
                                                                        {ticket.parkedAt.toDateString() === new Date().toDateString()
                                                                            ? ticket.parkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                                                            : ticket.parkedAt.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                                                    </span>
                                                                    <div className="flex items-center gap-2 shrink-0">
                                                                        <button onClick={() => resumeTicket(ticket.id)} className="text-brand-600 hover:text-brand-800" title="Resume"><PlayCircle className="w-4 h-4" /></button>
                                                                        <button onClick={() => discardTicket(ticket.id)} className="text-gray-300 hover:text-red-500" title="Discard"><Trash2 className="w-4 h-4" /></button>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        );
                                                    })
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* KEYBOARD SHORTCUTS */}
                                <button
                                    onClick={() => setShortcutsHelpOpen(true)}
                                    title="Keyboard shortcuts (?)"
                                    className="flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-white text-gray-400 hover:bg-gray-100 border border-gray-200 transition-colors"
                                >
                                    <Keyboard className="h-3 w-3" />
                                    Shortcuts
                                </button>

                                {/* CONNECTION / SYNC STATUS */}
                                <ConnectionPill />
                            </div>
                            <div className="flex items-center gap-2">
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                                Cashier: {user?.name || 'Admin'}
                                {activeSession && (
                                    <button
                                        onClick={() => setCloseTillModalOpen(true)}
                                        className="ml-3 px-2 py-0.5 bg-red-50 text-red-600 text-[10px] rounded hover:bg-red-100 transition-colors uppercase tracking-wider"
                                    >
                                        End Session
                                    </button>
                                )}
                                {selectedCustomer && (
                                    <span className="text-gray-300 ml-2">#{selectedCustomer.code}</span>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Cart Items Table */}
                    <div className="flex-1 overflow-auto bg-white">
                        <table className="w-full text-left">
                            <thead className="bg-white sticky top-0 z-10">
                                <tr className="text-mid-grey text-[10px] font-semibold uppercase tracking-widest border-b border-gray-100">
                                    <th className="py-3 pl-8 w-[40%]">Item Details</th>
                                    <th className="py-3 text-center w-[20%]">Qty</th>
                                    <th className="py-3 text-right w-[20%]">Price</th>
                                    <th className="py-3 text-right pr-8 w-[20%]">Total</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {cart.length === 0 ? (
                                    <tr>
                                        <td colSpan={4} className="text-center py-28">
                                            <div className="w-16 h-16 mx-auto mb-5 rounded-2xl bg-surface-muted flex items-center justify-center text-mid-grey">
                                                <Package className="w-8 h-8" strokeWidth={1.5} />
                                            </div>
                                            <p className="font-semibold text-charcoal mb-1">Your cart is empty</p>
                                            <p className="text-sm text-gray-500">Scan a barcode or search products to add items</p>
                                        </td>
                                    </tr>
                                ) : (
                                    cart.map(item => {
                                        const stock = item.inventory?.reduce((acc, curr) => acc + curr.quantity, 0) || 0;
                                        const isMaxed = item.cartQty >= stock;

                                        return (
                                            <tr key={item.id} className="group hover:bg-gray-50/50 transition-colors">
                                                <td className="py-4 pl-8">
                                                    <div className="font-semibold text-gray-900 text-sm">{item.name}</div>
                                                    <div className="text-[10px] font-semibold text-gray-400 mt-0.5 uppercase tracking-wider">{item.sku}</div>
                                                </td>
                                                <td className="py-4 text-center">
                                                    <div className="inline-flex items-center border border-gray-200 rounded-lg p-0.5 bg-white shadow-sm">
                                                        <button onClick={() => updateQty(item.id, -1)} className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-brand-600 hover:bg-brand-50 rounded font-semibold transition-colors">-</button>
                                                        <span className="w-8 text-center font-semibold text-gray-900 text-sm">{item.cartQty}</span>
                                                        <button
                                                            onClick={() => updateQty(item.id, 1)}
                                                            disabled={isMaxed}
                                                            className={`w-6 h-6 flex items-center justify-center rounded font-semibold transition-colors ${isMaxed ? 'text-gray-200 cursor-not-allowed' : 'text-gray-400 hover:text-brand-600 hover:bg-brand-50'}`}
                                                        >
                                                            +
                                                        </button>
                                                    </div>
                                                    {isMaxed && <div className="text-[9px] text-red-500 font-semibold mt-1 uppercase tracking-wide">Max Reached</div>}
                                                </td>
                                                <td className="py-4 text-right text-gray-500 font-medium text-sm">{formatCurrency(item.price, user?.currency, user?.locale)}</td>
                                                <td className="py-4 pr-8 text-right">
                                                    <div className="font-semibold text-gray-900 text-sm">{formatCurrency(Number(item.price) * item.cartQty, user?.currency, user?.locale)}</div>
                                                    <button onClick={() => removeFromCart(item.id)} className="text-[10px] font-semibold text-red-400 hover:text-red-600 opacity-0 group-hover:opacity-100 transition-opacity mt-1 uppercase tracking-wider">Remove</button>
                                                </td>
                                            </tr>
                                        )
                                    })
                                )}
                            </tbody>
                        </table>
                        <div ref={cartEndRef} />
                    </div>

                    {/* Footer Payment */}
                    <div className="p-6 bg-white border-t border-gray-100">
                        <div className="space-y-1 mb-3 text-right">
                            <div className="flex justify-end gap-12 text-xs font-medium text-gray-500">
                                <span>Subtotal</span>
                                <span className="text-gray-900 font-semibold w-24">{formatCurrency(subtotal, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="flex justify-end gap-12 text-xs font-medium text-gray-500 items-center">
                                <div className="flex items-center gap-2">
                                    <span>Discount</span>
                                    {appliedDiscount && (
                                        <span className="text-[10px] bg-brand-100 text-brand-700 px-1.5 py-0.5 rounded font-semibold uppercase">
                                            {appliedDiscount.name}
                                            {/* Tells the cashier the till chose this, not them. */}
                                            {discountIsAuto && <span className="ml-1 opacity-70">· auto</span>}
                                        </span>
                                    )}
                                    <button onClick={() => setDiscountModalOpen(true)} className="text-[10px] text-brand-600 font-semibold hover:underline uppercase tracking-wider">
                                        {appliedDiscount ? 'Edit' : 'Add'}
                                    </button>
                                </div>
                                <span className={`${discountAmount > 0 ? "text-green-600 font-semibold" : "text-gray-900 font-semibold"} w-24`}>-{formatCurrency(discountAmount, user?.currency, user?.locale)}</span>
                            </div>
                            {/* A targeted discount that matches nothing in the cart would
                                otherwise just show as zero with no explanation. */}
                            {discountMatchesNothing && (
                                <p className="text-[11px] text-amber-700 bg-amber-50 rounded px-2 py-1.5 text-left leading-snug">
                                    “{appliedDiscount?.name}” only applies to specific{' '}
                                    {appliedDiscount?.targetType === 'CATEGORY' ? 'categories' : 'products'}, and nothing
                                    in this cart qualifies.
                                </p>
                            )}
                            <div className="flex justify-end gap-12 text-xs font-medium text-gray-500">
                                <span>Tax ({(totalTaxRate * 100).toFixed(0)}%)</span>
                                <span className="text-gray-900 font-semibold w-24">{formatCurrency(taxAmount, user?.currency, user?.locale)}</span>
                            </div>
                            <div className="pt-2 mt-2 border-t border-gray-200">
                                <div className="flex justify-end items-end gap-12">
                                    <div className="text-right">
                                        <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-widest block mb-0.5">Total Due</span>
                                        <div className="text-3xl font-semibold text-gray-900 leading-none">{formatCurrency(cartTotal, user?.currency, user?.locale)}</div>
                                        <div className="text-[10px] text-gray-400 mt-1 font-medium">{cart.reduce((a, b) => a + b.cartQty, 0)} Items</div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="flex gap-2">
                            <button
                                onClick={parkSale}
                                disabled={cart.length === 0}
                                title="Park this sale to serve another customer"
                                className="shrink-0 px-4 py-3.5 rounded-xl font-semibold text-sm bg-white border border-gray-200 text-charcoal hover:bg-surface-muted disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
                            >
                                <PauseCircle className="w-4 h-4" />
                                Park
                            </button>
                            <button
                                onClick={() => {
                                    setCheckoutModalOpen(true);
                                    setSelectedPaymentMethod('CASH');
                                }}
                                disabled={cart.length === 0}
                                className="group flex-1 bg-brand-500 hover:bg-brand-600 text-white py-3.5 rounded-xl font-semibold text-base shadow-soft disabled:bg-gray-200 disabled:text-gray-400 disabled:shadow-none disabled:cursor-not-allowed transition-all flex items-center justify-center gap-3"
                            >
                                <span>Proceed to Payment</span>
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 transform group-hover:translate-x-1 transition-transform" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M12.293 5.293a1 1 0 011.414 0l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414-1.414L14.586 11H3a1 1 0 110-2h11.586l-2.293-2.293a1 1 0 010-1.414z" clipRule="evenodd" />
                                </svg>
                            </button>
                        </div>

                        {!activeSession && (
                            <button onClick={() => setCloseTillModalOpen(true)} className="w-full mt-4 text-xs font-semibold text-gray-400 hover:text-gray-600 uppercase tracking-widest">
                                Manager Options
                            </button>
                        )}
                    </div>
                </div>

                {/* RIGHT: RESOURCES */}
                <div className="w-[420px] bg-white flex flex-col z-10 m-6 ml-0 rounded-2xl shadow-card border border-gray-100/80 overflow-hidden">
                    {/* Tabs */}
                    <div className="flex p-4 gap-2 bg-white">
                        <button
                            onClick={() => setActiveTab('products')}
                            className={`flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2 ${activeTab === 'products' ? 'bg-brand-50 text-brand-700' : 'text-gray-500 hover:bg-gray-50'
                                }`}
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>
                            Products
                        </button>
                        <button
                            onClick={() => setActiveTab('customers')}
                            className={`flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2 ${activeTab === 'customers' ? 'bg-brand-50 text-brand-700' : 'text-gray-500 hover:bg-gray-50'
                                }`}
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" /></svg>
                            Customers
                        </button>
                    </div>

                    {/* CONTENT AREA */}
                    <div className="flex-1 flex flex-col overflow-hidden bg-white">
                        {activeTab === 'products' ? (
                            <>
                                <div className="px-4 pb-4">
                                    <div className="relative group">
                                        <span className="absolute left-4 top-3.5 text-gray-400 group-focus-within:text-brand-500 transition-colors">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                                        </span>
                                        <input
                                            ref={searchInputRef}
                                            className="w-full bg-gray-50 border border-transparent focus:bg-white focus:border-brand-100 rounded-xl py-3 pl-11 pr-4 text-gray-800 placeholder-gray-400 focus:ring-4 focus:ring-brand-500/10 transition-all font-medium"
                                            placeholder="Search by Name, SKU..."
                                            value={search}
                                            onChange={e => setSearch(e.target.value)}
                                            autoFocus
                                        />
                                    </div>
                                    {categories.length > 0 && (
                                        <div className="flex items-center gap-1.5 mt-3 overflow-x-auto custom-scrollbar pb-1">
                                            <button
                                                onClick={() => setSelectedCategory('')}
                                                className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${!selectedCategory ? 'bg-brand-500 text-white' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'}`}
                                            >
                                                All
                                            </button>
                                            {categories.map(cat => (
                                                <button
                                                    key={cat.id}
                                                    onClick={() => setSelectedCategory(cat.id)}
                                                    className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${selectedCategory === cat.id ? 'bg-brand-500 text-white' : 'bg-gray-50 text-gray-500 hover:bg-gray-100'}`}
                                                >
                                                    {cat.name}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div className="flex-1 overflow-y-auto px-2 space-y-1 pb-2">
                                    {filteredProducts.map(product => {
                                        const stock = product.inventory?.reduce((acc, curr) => acc + curr.quantity, 0) || 0;
                                        const isLow = stock <= (product.minStockLevel || 0);

                                        return (
                                            <button
                                                key={product.id}
                                                onClick={() => addToCart(product)}
                                                className="w-full flex items-center p-2 bg-white hover:bg-brand-50 border border-gray-100 hover:border-brand-200 rounded-lg transition-all group text-left h-14"
                                            >
                                                <div className="w-10 h-10 rounded bg-gray-50 flex items-center justify-center text-gray-300 mr-3 flex-shrink-0 group-hover:bg-brand-100 group-hover:text-brand-600 transition-colors">
                                                    <Package className="w-5 h-5" />
                                                </div>
                                                <div className="flex-1 min-w-0 pr-3">
                                                    <div className="flex items-center justify-between">
                                                        <span className="font-semibold text-gray-800 text-sm truncate group-hover:text-brand-900">{product.name}</span>
                                                        <span className="font-semibold text-gray-900 text-sm ml-2">
                                                            {formatCurrency(product.price, user?.currency, user?.locale)}
                                                        </span>
                                                    </div>
                                                    <div className="flex items-center justify-between mt-0.5">
                                                        <span className="text-[10px] text-gray-400 font-mono truncate">{product.sku}</span>
                                                        <span className={`text-[10px] font-semibold ${isLow ? 'text-amber-600' : 'text-green-600'} flex items-center gap-1`}>
                                                            {isLow && <AlertCircle size={10} />}
                                                            {stock} units
                                                        </span>
                                                    </div>
                                                </div>
                                            </button>
                                        );
                                    })}
                                    {hasMoreProducts && (
                                        <div className="text-center pt-2 pb-4">
                                            <button
                                                onClick={() => loadProducts(false)}
                                                disabled={loadingMoreProducts}
                                                className="text-brand-600 text-xs font-semibold uppercase tracking-widest hover:underline disabled:opacity-50"
                                            >
                                                {loadingMoreProducts ? 'Loading...' : 'Load More'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </>
                        ) : (
                            <>
                                <div className="px-4 pb-4">
                                    <div className="relative group">
                                        <span className="absolute left-4 top-3.5 text-gray-400 group-focus-within:text-brand-500 transition-colors">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                                        </span>
                                        <input
                                            className="w-full bg-gray-50 border border-transparent focus:bg-white focus:border-brand-100 rounded-xl py-3 pl-11 pr-4 text-gray-800 placeholder-gray-400 focus:ring-4 focus:ring-brand-500/10 transition-all font-medium"
                                            placeholder="Search customers..."
                                            value={customerSearch}
                                            onChange={e => setCustomerSearch(e.target.value)}
                                            autoFocus
                                        />
                                    </div>
                                    <button
                                        onClick={() => setSelectedCustomer(null)}
                                        className={`w-full py-3 mt-3 text-xs font-semibold rounded-xl border border-dashed border-gray-300 hover:border-brand-500 hover:text-brand-600 transition uppercase tracking-wide ${!selectedCustomer ? 'bg-brand-50 border-brand-200 text-brand-600' : 'text-gray-400'}`}
                                    >
                                        Reset to Walk-In Default
                                    </button>
                                </div>
                                <div className="flex-1 overflow-y-auto px-4 space-y-2 pb-4">
                                    {filteredCustomers.map(customer => (
                                        <button
                                            key={customer.id}
                                            onClick={() => setSelectedCustomer(customer)}
                                            className={`w-full flex items-center p-2 border hover:bg-brand-50 hover:border-brand-200 rounded-lg transition-all group text-left h-14 ${selectedCustomer?.id === customer.id ? 'bg-brand-600 border-brand-600 hover:bg-brand-700 text-white' : 'bg-white border-gray-100'}`}
                                        >
                                            <div className={`w-10 h-10 rounded flex items-center justify-center mr-3 flex-shrink-0 transition-colors ${selectedCustomer?.id === customer.id ? 'bg-white/20 text-white' : 'bg-gray-50 text-gray-400 group-hover:bg-brand-100 group-hover:text-brand-600'}`}>
                                                <User className="w-5 h-5" />
                                            </div>
                                            <div className="flex-1 min-w-0 pr-3">
                                                <div className="flex items-center justify-between">
                                                    <span className={`font-semibold text-sm truncate ${selectedCustomer?.id === customer.id ? 'text-white' : 'text-gray-800'}`}>{customer.name}</span>
                                                    {(customer as any).isLoyaltyMember && (
                                                        <div className={`flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${selectedCustomer?.id === customer.id ? 'bg-white/20 text-white' : 'bg-brand-100 text-brand-700'}`}>
                                                            <Award size={10} />
                                                            <span>{(customer as any).loyaltyPoints || 0}</span>
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="flex items-center justify-between mt-0.5">
                                                    <div className={`flex items-center gap-1 text-[10px] truncate ${selectedCustomer?.id === customer.id ? 'text-brand-200' : 'text-gray-400'}`}>
                                                        <Phone size={10} />
                                                        <span>{customer.phone || 'No Phone'}</span>
                                                    </div>
                                                    {selectedCustomer?.id === customer.id && (
                                                        <span className="text-[10px] font-semibold bg-white text-brand-600 px-1.5 rounded">Selected</span>
                                                    )}
                                                </div>
                                            </div>
                                        </button>
                                    ))}
                                    {hasMoreCustomers && (
                                        <div className="text-center pt-2 pb-4">
                                            <button
                                                onClick={() => loadCustomers(false)}
                                                disabled={loadingMoreCustomers}
                                                className="text-brand-600 text-xs font-semibold uppercase tracking-widest hover:underline disabled:opacity-50"
                                            >
                                                {loadingMoreCustomers ? 'Loading...' : 'Load More'}
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                </div>

                {/* MODALS */}

                {/* Checkout Modal */}
                {checkoutModalOpen && (
                    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 backdrop-blur-sm">
                        <div className="bg-white p-8 rounded-2xl shadow-lifted w-96 transform transition-all scale-100">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-2xl font-semibold">Payment Method</h3>
                                <button onClick={() => setCheckoutModalOpen(false)} className="text-gray-400 hover:text-gray-600 bg-gray-100 w-8 h-8 rounded-full flex items-center justify-center"><X className="w-4 h-4" /></button>
                            </div>

                            <div className="text-center mb-8">
                                <p className="text-gray-500 text-sm uppercase tracking-wider mb-1">Total to Pay</p>
                                <div className="text-5xl font-semibold text-gray-800">
                                    {formatCurrency(cartTotal, user?.currency, user?.locale)}
                                </div>
                            </div>

                            {/* Payment Methods */}
                            <div className="grid grid-cols-3 gap-4 mb-8">
                                <button
                                    onClick={() => setSelectedPaymentMethod('CASH')}
                                    className={`p-4 border-2 rounded-2xl flex flex-col items-center relative transition-all ${selectedPaymentMethod === 'CASH' ? 'border-brand-600 bg-brand-50' : 'border-gray-100 hover:border-brand-200'}`}>
                                    {selectedPaymentMethod === 'CASH' && <div className="absolute -top-3 bg-brand-600 text-white text-[10px] px-2 py-0.5 rounded-full font-semibold">SELECTED</div>}
                                    <Banknote className={`w-7 h-7 mb-2 ${selectedPaymentMethod === 'CASH' ? 'text-brand-700' : 'text-gray-400'}`} strokeWidth={1.75} />
                                    <span className={`font-semibold ${selectedPaymentMethod === 'CASH' ? 'text-brand-800' : 'text-gray-600'}`}>Cash</span>
                                </button>
                                <button
                                    onClick={() => setSelectedPaymentMethod('CARD')}
                                    className={`p-4 border-2 rounded-2xl flex flex-col items-center relative transition-all ${selectedPaymentMethod === 'CARD' ? 'border-brand-600 bg-brand-50' : 'border-gray-100 hover:border-brand-200'}`}>
                                    {selectedPaymentMethod === 'CARD' && <div className="absolute -top-3 bg-brand-600 text-white text-[10px] px-2 py-0.5 rounded-full font-semibold">SELECTED</div>}
                                    <CreditCard className={`w-7 h-7 mb-2 ${selectedPaymentMethod === 'CARD' ? 'text-brand-700' : 'text-gray-400'}`} strokeWidth={1.75} />
                                    <span className={`font-semibold ${selectedPaymentMethod === 'CARD' ? 'text-brand-800' : 'text-gray-600'}`}>Card</span>
                                </button>
                                <button
                                    onClick={() => setSelectedPaymentMethod('BANK_TRANSFER')}
                                    className={`p-4 border-2 rounded-2xl flex flex-col items-center relative transition-all ${selectedPaymentMethod === 'BANK_TRANSFER' ? 'border-brand-600 bg-brand-50' : 'border-gray-100 hover:border-brand-200'}`}>
                                    {selectedPaymentMethod === 'BANK_TRANSFER' && <div className="absolute -top-3 bg-brand-600 text-white text-[10px] px-2 py-0.5 rounded-full font-semibold">SELECTED</div>}
                                    <Landmark className={`w-7 h-7 mb-2 ${selectedPaymentMethod === 'BANK_TRANSFER' ? 'text-brand-700' : 'text-gray-400'}`} strokeWidth={1.75} />
                                    <span className={`font-semibold ${selectedPaymentMethod === 'BANK_TRANSFER' ? 'text-brand-800' : 'text-gray-600'}`}>Transfer</span>
                                </button>
                                <button
                                    onClick={() => setSplitModalOpen(true)}
                                    className={`p-4 border-2 rounded-2xl flex flex-col items-center relative transition-all border-dashed border-brand-300 hover:bg-brand-50`}>
                                    <Scissors className="w-7 h-7 mb-2 text-brand-500" strokeWidth={1.75} />
                                    <span className="font-semibold text-brand-600">Split / Multi</span>
                                </button>
                            </div>

                            <div className="mb-6">
                                <label className="block text-sm font-semibold text-gray-700 mb-2">
                                    {splitPayments.length > 0 ? 'Split Payment Configured' : (selectedPaymentMethod === 'CASH' ? 'Amount Tendered' : 'Transaction Amount')}
                                </label>
                                {splitPayments.length > 0 ? (
                                    <div className="bg-green-50 border border-green-200 rounded-xl p-4 flex justify-between items-center cursor-pointer hover:bg-green-100" onClick={() => setSplitModalOpen(true)}>
                                        <div className="font-semibold text-green-800">
                                            {splitPayments.length} Payments Added
                                        </div>
                                        <div className="font-mono font-semibold text-green-700">
                                            {formatCurrency(splitPayments.reduce((s, p) => s + p.amount, 0), user?.currency, user?.locale)}
                                        </div>
                                    </div>
                                ) : (
                                    <div className="relative">
                                        <span className="absolute left-4 top-4 text-gray-400 text-lg">
                                            {formatCurrency(0, user?.currency, user?.locale).replace(/[\d\s.,]/g, '')}
                                        </span>
                                        <input
                                            ref={tenderedInputRef}
                                            type="number"
                                            autoFocus
                                            className="w-full text-3xl py-3 pl-8 pr-4 border-2 border-gray-200 rounded-xl text-right font-semibold focus:border-brand-500 focus:outline-none text-gray-800"
                                            placeholder="0.00"
                                            value={tendered}
                                            onFocus={e => e.target.select()}
                                            onChange={e => {
                                                setTenderedTouched(true);
                                                setTendered(e.target.value);
                                            }}
                                            onKeyDown={e => {
                                                if (e.key !== 'Enter') return;
                                                e.preventDefault();
                                                const tendVal = parseFloat(tendered) || 0;
                                                if (isProcessingCheckout || (tendVal > 0 && tendVal < cartTotal - 0.005)) return;
                                                handleCheckout();
                                            }}
                                        />
                                        <p className="text-xs text-gray-400 mt-1.5 text-right">
                                            {tenderedTouched ? 'Press Enter to complete' : 'Exact amount — press Enter to accept, or type the amount received'}
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Loyalty Redemption UI */}
                            {selectedCustomer && selectedCustomer.isLoyaltyMember && (selectedCustomer.loyaltyPoints > 0) && (
                                <div className="mb-6 bg-brand-50 p-4 rounded-xl border border-brand-100">
                                    <div className="flex justify-between items-center mb-2">
                                        <span className="text-sm font-semibold text-brand-900">Loyalty Points</span>
                                        <span className="text-xs font-medium text-brand-600 px-2 py-0.5 bg-white rounded-full border border-brand-200">
                                            Balance: {selectedCustomer.loyaltyPoints}
                                        </span>
                                    </div>
                                    <div className="flex items-center gap-3">
                                        <div className="relative inline-block w-10 mr-2 align-middle select-none transition duration-200 ease-in">
                                            <input
                                                type="checkbox"
                                                name="toggle"
                                                id="loyalty-toggle"
                                                className="toggle-checkbox absolute block w-5 h-5 rounded-full bg-white border-4 appearance-none cursor-pointer border-gray-300 checked:right-0 checked:border-green-400 transition-all duration-300 ease-in-out"
                                                checked={usePoints}
                                                onChange={(e) => {
                                                    const checked = e.target.checked;
                                                    setUsePoints(checked);
                                                    if (checked) {
                                                        const rate = Number(user?.tenant?.loyaltyRedeemRate) || 0.10;
                                                        // Calculate val: points * rate
                                                        // Limit by subtotal
                                                        const maxUseful = Math.ceil(payableBeforePoints / rate - 1e-9);
                                                        setPointsToRedeem(Math.min(selectedCustomer.loyaltyPoints, maxUseful));
                                                    } else {
                                                        setPointsToRedeem(0);
                                                    }
                                                }}
                                                style={usePoints ? { right: 0, borderColor: '#68D391' } : { right: 'auto', left: 0 }}
                                            />
                                            <label
                                                htmlFor="loyalty-toggle"
                                                className={`toggle-label block overflow-hidden h-5 rounded-full cursor-pointer ${usePoints ? 'bg-green-400' : 'bg-gray-300'}`}
                                            ></label>
                                        </div>
                                        <span className="text-sm font-medium text-gray-700">Redeem Points (Rate: {formatCurrency(Number(user?.tenant?.loyaltyRedeemRate) || 0.10, user?.currency, user?.locale)} per point)</span>
                                    </div>

                                    {usePoints && (
                                        <div className="mt-3">
                                            <div className="flex justify-between items-center text-xs text-gray-500 mb-1">
                                                <span>Points to Redeem</span>
                                                <span className="font-semibold text-green-600">-{formatCurrency(Math.min(pointsToRedeem * (Number(user?.tenant?.loyaltyRedeemRate) || 0.10), payableBeforePoints), user?.currency, user?.locale)}</span>
                                            </div>
                                            <input
                                                type="range"
                                                min="0"
                                                max={Math.min(selectedCustomer.loyaltyPoints, Math.ceil(payableBeforePoints / (Number(user?.tenant?.loyaltyRedeemRate) || 0.10) - 1e-9))}
                                                value={pointsToRedeem}
                                                onChange={(e) => setPointsToRedeem(parseInt(e.target.value))}
                                                className="w-full h-2 bg-brand-200 rounded-lg appearance-none cursor-pointer"
                                            />
                                            <div className="text-right text-xs font-semibold text-brand-700 mt-1">{pointsToRedeem} Points</div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {(() => {
                                const tendVal = parseFloat(tendered) || 0;
                                // Compare in kobo/cents so a prefilled "945.00" against a
                                // float total of 945.0000001 isn't read as short.
                                const change = Math.round((tendVal - cartTotal) * 100) / 100;
                                const remaining = -change;

                                return (
                                    <div className="space-y-4">
                                        {tendVal > 0 && (
                                            <div className={`p-4 rounded-xl flex justify-between items-center ${change >= 0 ? 'bg-green-100 text-green-900' : 'bg-red-50 text-red-900'
                                                }`}>
                                                <span className="font-semibold text-sm uppercase">{change >= 0 ? 'Change Due' : 'Remaining'}</span>
                                                <span className="text-2xl font-semibold font-mono">
                                                    {formatCurrency(Math.abs(change >= 0 ? change : remaining), user?.currency, user?.locale)}
                                                </span>
                                            </div>
                                        )}

                                        <button
                                            onClick={() => handleCheckout()}
                                            disabled={(change < 0 && tendVal > 0) || isProcessingCheckout}
                                            className={`w-full py-4 rounded-xl font-semibold text-white shadow-soft transition-all transform active:scale-[0.98] ${(change < 0 && tendVal > 0) || isProcessingCheckout ? 'bg-gray-200 text-gray-400 cursor-not-allowed shadow-none' : 'bg-brand-500 hover:bg-brand-600'
                                                }`}
                                        >
                                            {isProcessingCheckout ? (
                                                <span className="flex items-center justify-center gap-2">
                                                    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                    </svg>
                                                    Verifying...
                                                </span>
                                            ) : 'Verify Cash Payment'}
                                        </button>
                                    </div>
                                );
                            })()}
                        </div>
                    </div>
                )}




                {/* Split Payment Modal */}
                {splitModalOpen && (
                    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 backdrop-blur-sm">
                        <div className="bg-white rounded-2xl shadow-lifted border border-gray-100/80 w-[800px] h-[600px] overflow-hidden flex transform scale-100">

                            {/* Left Panel: Summary */}
                            <div className="w-[300px] bg-brand-50 border-r border-brand-100 p-8 flex flex-col justify-between relative">
                                <div>
                                    <h3 className="text-xl font-semibold tracking-tight mb-8 flex items-center gap-2 text-gray-900">
                                        <div className="w-8 h-8 rounded-lg bg-brand-500 flex items-center justify-center text-white">
                                            <Scissors className="w-4 h-4" strokeWidth={1.75} />
                                        </div>
                                        Split Pay
                                    </h3>

                                    <div className="space-y-6">
                                        <div>
                                            <div className="text-mid-grey text-xs font-semibold uppercase tracking-widest mb-1">Total Amount</div>
                                            <div className="text-3xl font-mono font-semibold tracking-tight text-gray-900">{formatCurrency(cartTotal, user?.currency, user?.locale)}</div>
                                        </div>

                                        <div className="h-px bg-brand-200"></div>

                                        <div>
                                            <div className="text-mid-grey text-xs font-semibold uppercase tracking-widest mb-1">Paid So Far</div>
                                            <div className="text-2xl font-mono text-brand-700 font-semibold">
                                                {formatCurrency(splitPayments.reduce((s, p) => s + p.amount, 0), user?.currency, user?.locale)}
                                            </div>
                                        </div>

                                        <div>
                                            <div className="text-mid-grey text-xs font-semibold uppercase tracking-widest mb-1">Remaining</div>
                                            <div className={`text-4xl font-mono font-semibold tracking-tighter ${cartTotal - splitPayments.reduce((s, p) => s + p.amount, 0) <= 0.01 ? 'text-brand-700' : 'text-amber-600'}`}>
                                                {formatCurrency(Math.max(0, cartTotal - splitPayments.reduce((s, p) => s + p.amount, 0)), user?.currency, user?.locale)}
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    <div className="text-mid-grey text-xs font-medium">Customer</div>
                                    <div className="font-semibold text-gray-800">{selectedCustomer ? selectedCustomer.name : 'Walk-in Customer'}</div>
                                    <div className="text-mid-grey text-xs font-medium mt-4">Transaction Ref</div>
                                    <div className="font-mono text-xs text-gray-500">#{Date.now().toString().slice(-6)}</div>
                                </div>
                            </div>

                            {/* Right Panel: Actions */}
                            <div className="flex-1 bg-white flex flex-col relative">
                                <button onClick={() => { setSplitPayments([]); setSplitModalOpen(false); }} className="absolute top-6 right-6 w-8 h-8 flex items-center justify-center rounded-full bg-gray-50 text-gray-400 hover:bg-gray-100 hover:text-gray-900 transition-colors z-10"><X className="w-4 h-4" /></button>

                                <div className="p-8 pb-0 flex-1 overflow-y-auto custom-scrollbar">
                                    <h4 className="text-gray-900 font-semibold mb-4 flex items-center justify-between">
                                        <span>Add Payment</span>
                                        {splitPayments.length > 0 && <span className="text-xs bg-gray-100 px-2 py-1 rounded-md text-gray-500">{splitPayments.length} Added</span>}
                                    </h4>

                                    {/* Input Amount */}
                                    <div className="mb-6">
                                        <div className="relative group">
                                            <span className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 text-xl pointer-events-none group-focus-within:text-brand-500 transition-colors">
                                                {formatCurrency(0, user?.currency, user?.locale).replace(/[\d\s.,]/g, '')}
                                            </span>
                                            <input
                                                type="number"
                                                value={splitAmount}
                                                onChange={(e) => setSplitAmount(e.target.value)}
                                                className="w-full h-14 pl-10 pr-20 bg-gray-50 border border-gray-200 rounded-xl text-2xl font-semibold text-gray-900 focus:bg-white focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10 transition-all outline-none"
                                                placeholder="0.00"
                                                autoFocus
                                            />
                                            <button
                                                onClick={() => setSplitAmount(Math.max(0, cartTotal - splitPayments.reduce((s, p) => s + p.amount, 0)).toFixed(2))}
                                                className="absolute right-2 top-1/2 transform -translate-y-1/2 bg-white shadow-sm border border-gray-200 hover:border-brand-300 text-[10px] font-semibold px-3 py-1.5 rounded-lg text-gray-600 uppercase tracking-wider transition-all"
                                            >
                                                Max
                                            </button>
                                        </div>
                                    </div>

                                    {/* Buttons Grid */}
                                    <div className="grid grid-cols-3 gap-3 mb-8">
                                        {([
                                            { id: 'CASH', Icon: Banknote, label: 'Cash' },
                                            { id: 'CARD', Icon: CreditCard, label: 'Card' },
                                            { id: 'BANK_TRANSFER', Icon: Landmark, label: 'Transfer' }
                                        ] as const).map(m => (
                                            <button
                                                key={m.id}
                                                onClick={() => {
                                                    const val = parseFloat(splitAmount);
                                                    if (!val || val <= 0) return toast.error('Enter a valid amount');
                                                    const paid = splitPayments.reduce((s, p) => s + p.amount, 0);
                                                    const remaining = cartTotal - paid;
                                                    // Allow Cash to exceed (for change)
                                                    if (m.id !== 'CASH' && val > remaining + 0.01) return toast.error('Amount exceeds remaining balance');

                                                    setSplitPayments([...splitPayments, { id: Date.now().toString(), method: m.id, amount: val }]);
                                                }}
                                                className="flex flex-col items-center justify-center p-3 rounded-xl border border-gray-200 bg-white hover:bg-brand-50 hover:border-brand-200 shadow-sm hover:shadow-md transition-all active:scale-95"
                                            >
                                                <m.Icon className="w-6 h-6 mb-1 text-brand-600" strokeWidth={1.75} />
                                                <div className="text-xs font-semibold text-gray-600">{m.label}</div>
                                            </button>
                                        ))}
                                    </div>

                                    {/* List */}
                                    <div className="flex-1">
                                        <h4 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Allocated Payments</h4>
                                        <div className="space-y-2">
                                            {splitPayments.map((p, idx) => {
                                                const PayIcon = p.method === 'CASH' ? Banknote : p.method === 'CARD' ? CreditCard : Landmark;
                                                return (
                                                <div key={idx} className="flex justify-between items-center p-3 bg-white border border-gray-100 rounded-lg shadow-sm group hover:border-gray-300 transition-colors">
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-8 h-8 rounded-full bg-brand-50 border border-brand-100 flex items-center justify-center text-brand-600"><PayIcon className="w-4 h-4" strokeWidth={1.75} /></div>
                                                        <span className="font-semibold text-gray-700 text-sm">{p.method}</span>
                                                    </div>
                                                    <div className="flex items-center gap-3">
                                                        <span className="font-mono font-semibold text-gray-900">{formatCurrency(p.amount, user?.currency, user?.locale)}</span>
                                                        <button onClick={() => setSplitPayments(prev => prev.filter((_, i) => i !== idx))} className="text-gray-300 hover:text-red-500 transition-colors"><X className="w-4 h-4" /></button>
                                                    </div>
                                                </div>
                                                );
                                            })}
                                            {splitPayments.length === 0 && (
                                                <div className="border-2 border-dashed border-gray-100 rounded-xl p-6 text-center">
                                                    <p className="text-gray-400 text-sm">No payments yet</p>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Footer Action */}
                                <div className="p-6 bg-canvas border-t border-gray-100">
                                    <button
                                        onClick={() => handleCheckout()}
                                        disabled={Math.max(0, cartTotal - splitPayments.reduce((s, p) => s + p.amount, 0)) > 0.01}
                                        className={`w-full py-4 rounded-xl font-semibold text-lg shadow-soft transition-all flex justify-center items-center gap-2 ${Math.max(0, cartTotal - splitPayments.reduce((s, p) => s + p.amount, 0)) > 0.01
                                            ? 'bg-gray-200 text-gray-400 cursor-not-allowed shadow-none'
                                            : 'bg-brand-500 hover:bg-brand-600 text-white active:scale-[0.99]'
                                            }`}
                                    >
                                        <span>Finalize Sale</span>
                                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* Discount Modal */}
                {discountModalOpen && (
                    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 backdrop-blur-sm">
                        <div className="bg-white p-6 rounded-2xl shadow-lifted w-96 transform transition-all">

                            {/* Header */}
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-xl font-semibold">
                                    {supervisorMode ? 'Manager Override' : (manualDiscountInput !== '') ? 'Manual Discount' : 'Apply Discount'}
                                </h3>
                                <button onClick={() => {
                                    setDiscountModalOpen(false);
                                    setSupervisorMode(false);
                                    setManualDiscountInput('');
                                    setSupervisorCreds({ email: '', password: '' });
                                }} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
                            </div>

                            {/* View 1: Supervisor Login */}
                            {supervisorMode ? (
                                <div className="space-y-4">
                                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-3">
                                        <div className="text-amber-600 mt-0.5">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                        </div>
                                        <div>
                                            <h4 className="text-sm font-semibold text-amber-800">Authorization Required</h4>
                                            <p className="text-xs text-amber-700 mt-1">
                                                A supervisor or manager must sign in to approve this manual discount.
                                            </p>
                                        </div>
                                    </div>
                                    <div>
                                        <label className="text-xs font-semibold text-gray-500 uppercase">Email</label>
                                        <input
                                            type="email"
                                            autoFocus
                                            className="w-full mt-1 p-3 border rounded-xl focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 outline-none"
                                            value={supervisorCreds.email}
                                            onChange={e => setSupervisorCreds(prev => ({ ...prev, email: e.target.value }))}
                                        />
                                    </div>
                                    <div>
                                        <label className="text-xs font-semibold text-gray-500 uppercase">Password</label>
                                        <input
                                            type="password"
                                            className="w-full mt-1 p-3 border rounded-xl focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 outline-none"
                                            value={supervisorCreds.password}
                                            onChange={e => setSupervisorCreds(prev => ({ ...prev, password: e.target.value }))}
                                        />
                                    </div>
                                    <button
                                        onClick={async () => {
                                            if (!supervisorCreds.email || !supervisorCreds.password) return toast.error('Please enter credentials');
                                            setVerifyingSupervisor(true);
                                            try {

                                                // Verify credentials
                                                // We use direct fetch to avoid messing with global auth state
                                                // Use API_URL from lib/api to ensure correct environment (Prod/Staging/Dev)
                                                const res = await fetch(`${API_URL}/auth/login`, {
                                                    method: 'POST',
                                                    headers: { 'Content-Type': 'application/json' },
                                                    body: JSON.stringify(supervisorCreds)
                                                });

                                                if (!res.ok) throw new Error('Invalid credentials');

                                                const data = await res.json();
                                                const role = data.user.role;
                                                const permissions = data.user.permissions || [];

                                                // Check permission
                                                const authorized = role === 'ADMIN' || role === 'Administrator' || permissions.includes('MANAGE_DISCOUNTS') || permissions.includes('*');

                                                if (authorized) {
                                                    toast.success(`Override Approved by ${data.user.name}`);
                                                    setSupervisorMode(false);
                                                    setManualDiscountInput('0.00'); // Unlock Manual Input
                                                } else {
                                                    toast.error('User does not have permission to authorize discounts.');
                                                }
                                            } catch (e) {
                                                console.error(e);
                                                toast.error('Authorization Failed');
                                            } finally {
                                                setVerifyingSupervisor(false);
                                            }
                                        }}
                                        disabled={verifyingSupervisor}
                                        className="w-full py-3 bg-black text-white rounded-xl font-semibold hover:bg-gray-800 disabled:opacity-50"
                                    >
                                        {verifyingSupervisor ? 'Verifying...' : 'Authorize Override'}
                                    </button>
                                </div>
                            ) : (manualDiscountInput !== '') ? (
                                /* View 2: Manual Input */
                                <div className="space-y-6">
                                    <div>
                                        <div className="flex justify-between items-center mb-2">
                                            <label className="text-sm font-semibold text-gray-500 uppercase">Discount Amount</label>
                                            <div className="flex bg-gray-100 p-1 rounded-lg">
                                                <button
                                                    onClick={() => setManualDiscountType('FIXED')}
                                                    className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${manualDiscountType === 'FIXED' ? 'bg-white shadow text-gray-900' : 'text-gray-500'}`}
                                                >
                                                    {formatCurrency(0, user?.currency, user?.locale).replace(/[\d\s.,]/g, '')} Fixed
                                                </button>
                                                <button
                                                    onClick={() => setManualDiscountType('PERCENTAGE')}
                                                    className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${manualDiscountType === 'PERCENTAGE' ? 'bg-white shadow text-gray-900' : 'text-gray-500'}`}
                                                >
                                                    % Percent
                                                </button>
                                            </div>
                                        </div>
                                        <div className="relative">
                                            <span className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 font-semibold">
                                                {manualDiscountType === 'FIXED' ? formatCurrency(0, user?.currency, user?.locale).replace(/[\d\s.,]/g, '') : '%'}
                                            </span>
                                            <input
                                                type="number"
                                                autoFocus
                                                value={manualDiscountInput}
                                                onChange={e => setManualDiscountInput(e.target.value)}
                                                className="w-full pl-8 pr-4 py-4 text-3xl font-semibold border rounded-xl focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10 outline-none"
                                                placeholder="0.00"
                                            />
                                        </div>
                                    </div>
                                    <div className="flex gap-3">
                                        <button
                                            onClick={() => setManualDiscountInput('')} // Back to List
                                            className="flex-1 py-3 bg-gray-100 text-gray-600 font-semibold rounded-xl hover:bg-gray-200"
                                        >
                                            Back
                                        </button>
                                        <button
                                            onClick={() => {
                                                const val = parseFloat(manualDiscountInput);
                                                if (val > 0) {
                                                    setAppliedDiscount({
                                                        name: manualDiscountType === 'PERCENTAGE' ? `Manual (${val}%)` : 'Manual Discount',
                                                        type: manualDiscountType, // 'FIXED' or 'PERCENTAGE'
                                                        value: val
                                                    });
                                                    // Hand-entered — outranks any automatic discount.
                                                    setDiscountIsAuto(false);
                                                    setAutoDiscountDismissed(false);
                                                    setDiscountModalOpen(false);
                                                    setManualDiscountInput('');
                                                    setManualDiscountType('FIXED');
                                                    toast.success('Manual Discount Applied');
                                                } else {
                                                    toast.error('Enter a valid amount');
                                                }
                                            }}
                                            className="flex-1 py-3 bg-brand-600 text-white font-semibold rounded-xl hover:bg-brand-700 shadow-soft"
                                        >
                                            Apply
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                /* View 3: Discount List */
                                <div className="space-y-3">
                                    {/* Discounts now apply on their own, so the cashier needs a
                                        way to take one off — e.g. when a customer is not entitled
                                        to it. Removing is remembered for this sale so the
                                        automatic selector does not put it straight back. */}
                                    {appliedDiscount && (
                                        <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-brand-50 border border-brand-100">
                                            <div className="min-w-0">
                                                <p className="text-sm font-semibold text-brand-900 truncate">
                                                    {appliedDiscount.name}
                                                </p>
                                                <p className="text-[11px] text-brand-700">
                                                    {discountIsAuto ? 'Applied automatically' : 'Applied by you'} · −{formatCurrency(discountAmount, user?.currency, user?.locale)}
                                                </p>
                                            </div>
                                            <button
                                                onClick={() => {
                                                    setAppliedDiscount(null);
                                                    setDiscountIsAuto(false);
                                                    setAutoDiscountDismissed(true);
                                                    setDiscountModalOpen(false);
                                                    toast.success('Discount removed from this sale');
                                                }}
                                                className="shrink-0 px-3 py-2 rounded-lg bg-white text-red-600 text-xs font-semibold hover:bg-red-50 border border-red-100"
                                            >
                                                Remove
                                            </button>
                                        </div>
                                    )}

                                    <h4 className="text-sm font-semibold text-gray-500 uppercase">System Discounts</h4>
                                    <div className="grid grid-cols-2 gap-2 max-h-60 overflow-y-auto custom-scrollbar">
                                        {discounts.map(d => (
                                            <button
                                                key={d.id}
                                                onClick={() => {
                                                    setAppliedDiscount({
                                                        id: d.id,
                                                        name: d.name,
                                                        type: d.type as any,
                                                        value: Number(d.value),
                                                        targetType: d.targetType,
                                                        targetValues: d.targetValues
                                                    });
                                                    // Chosen by hand — the automatic selector must not replace it.
                                                    setDiscountIsAuto(false);
                                                    setAutoDiscountDismissed(false);
                                                    setDiscountModalOpen(false);
                                                }}
                                                className="p-3 border rounded-lg text-sm hover:bg-brand-50 hover:border-brand-500 text-left transition-colors"
                                            >
                                                <div className="font-semibold text-brand-700">{d.name}</div>
                                                <div className="text-xs text-gray-500">
                                                    {d.type === 'PERCENTAGE' ? `${d.value}% Off` : `-${formatCurrency(Number(d.value), user?.currency, user?.locale)}`}
                                                </div>
                                            </button>
                                        ))}
                                    </div>

                                    <div className="relative flex py-2 items-center my-4">
                                        <div className="flex-grow border-t border-gray-300"></div>
                                        <span className="flex-shrink-0 mx-4 text-gray-400 text-xs uppercase">Or Manual</span>
                                        <div className="flex-grow border-t border-gray-300"></div>
                                    </div>

                                    <button onClick={() => {
                                        // CHECK PERMISSION
                                        if (hasPermission('MANAGE_DISCOUNTS')) {
                                            setManualDiscountInput('0.00');
                                        } else {
                                            setSupervisorMode(true);
                                        }
                                    }} className="w-full py-3 border border-dashed border-gray-300 rounded-xl text-sm font-semibold text-gray-500 hover:bg-gray-50 hover:text-brand-600 hover:border-brand-300 transition-all flex items-center justify-center gap-2">
                                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                        Enter Manual Amount
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* Keyboard Shortcuts Help */}
                {shortcutsHelpOpen && (
                    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 backdrop-blur-sm" onClick={() => setShortcutsHelpOpen(false)}>
                        <div className="bg-white p-6 rounded-2xl shadow-lifted w-80" onClick={e => e.stopPropagation()}>
                            <div className="flex justify-between items-center mb-4">
                                <h3 className="text-lg font-semibold flex items-center gap-2"><Keyboard className="w-4 h-4 text-brand-600" /> Keyboard Shortcuts</h3>
                                <button onClick={() => setShortcutsHelpOpen(false)} className="text-gray-400 hover:text-gray-600"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="space-y-2.5">
                                {[
                                    { key: '/', desc: 'Focus product search' },
                                    { key: 'F2', desc: 'Open payment' },
                                    { key: 'F4', desc: 'Apply discount' },
                                    { key: 'Esc', desc: 'Close current dialog' },
                                    { key: '?', desc: 'Toggle this help' },
                                ].map(s => (
                                    <div key={s.key} className="flex items-center justify-between text-sm">
                                        <span className="text-gray-600">{s.desc}</span>
                                        <kbd className="px-2 py-1 bg-gray-100 border border-gray-200 rounded-md text-xs font-mono font-semibold text-gray-700">{s.key}</kbd>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {/* Receipt Modal (Success) */}
                {receiptModalOpen && lastSale && (
                    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 backdrop-blur-sm">
                        <div className="bg-white rounded-2xl shadow-lifted w-[400px] overflow-hidden">
                            <div className="bg-green-500 p-6 text-center text-white">
                                <div className="w-16 h-16 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-4 backdrop-blur-md">
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                                </div>
                                <h2 className="text-2xl font-semibold uppercase tracking-wide">Sale Complete!</h2>
                                <p className="opacity-90 font-medium">Receipt {receiptNumber(lastSale.id)}</p>
                            </div>
                            <div className="p-8">
                                <div className="space-y-4 mb-8">
                                    <div className="flex justify-between items-center text-sm">
                                        <span className="text-gray-500 font-semibold uppercase tracking-wider">Total</span>
                                        <span className="text-xl font-semibold text-gray-900">{formatCurrency(lastSale.total, user?.currency, user?.locale)}</span>
                                    </div>
                                    <div className="flex justify-between items-center text-sm">
                                        <span className="text-gray-500 font-semibold uppercase tracking-wider">Change</span>
                                        <span className="text-xl font-semibold text-green-600">{formatCurrency(lastSale.change, user?.currency, user?.locale)}</span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                    <div className="col-span-2 grid grid-cols-2 gap-2">
                                        <button onClick={() => {
                                            toast.promise(handlePrint(), {
                                                loading: 'Sending to printer...',
                                                success: 'Sent!',
                                                error: 'Print failed'
                                            });
                                        }} className="py-4 bg-brand-500 hover:bg-brand-600 text-white rounded-xl font-semibold shadow-soft transition-all flex items-center justify-center gap-2">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" /></svg>
                                            <span>USB Print</span>
                                        </button>
                                        <button onClick={() => window.print()} className="py-4 bg-brand-50 hover:bg-brand-100 text-brand-700 border border-brand-200 rounded-xl font-semibold transition-all flex items-center justify-center gap-2">
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                                            <span>Browser Print</span>
                                        </button>
                                    </div>
                                    <button onClick={() => setReceiptModalOpen(false)} className="py-4 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl font-semibold transition-colors">
                                        New Sale
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                <OpenTillModal
                    isOpen={isTillModalOpen && !activeSession && !checkingSession}
                    onClose={() => setIsTillModalOpen(false)}
                    onSuccess={(session) => {
                        setActiveSession(session);
                        setIsTillModalOpen(false);
                    }}
                />
                <CloseTillModal
                    isOpen={closeTillModalOpen}
                    sessionId={activeSession?.id}
                    onClose={() => setCloseTillModalOpen(false)}
                    onSuccess={() => {
                        const closedId = activeSession?.id;
                        setCloseTillModalOpen(false);
                        setActiveSession(null);
                        if (closedId) setReportSessionId(closedId);
                        else setIsTillModalOpen(true);
                    }}
                />
            </div>

            <ReceiptTemplate sale={lastSale} user={user} store={activeStore} />
            {reportSessionId && (
                <div className="fixed inset-0 z-50 flex items-center justify-center">
                    <ReportResult
                        sessionId={reportSessionId}
                        onClose={() => {
                            setReportSessionId(null);
                            setIsTillModalOpen(true);
                        }}
                    />
                </div>
            )}
        </div>
    );
}

function ConnectionPill() {
    const [online, setOnline] = useState(true);
    const [pending, setPending] = useState(0);

    useEffect(() => {
        setOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);

        const goOnline = () => setOnline(true);
        const goOffline = () => setOnline(false);
        window.addEventListener('online', goOnline);
        window.addEventListener('offline', goOffline);

        const updateCount = () => {
            db.syncQueue.count().then(setPending).catch(() => { });
        };
        updateCount();
        const interval = setInterval(updateCount, 5000);

        return () => {
            window.removeEventListener('online', goOnline);
            window.removeEventListener('offline', goOffline);
            clearInterval(interval);
        };
    }, []);

    if (online && pending === 0) {
        return (
            <div className="flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-green-50 text-green-700 border border-green-100">
                <Wifi className="h-3 w-3" />
                Synced
            </div>
        );
    }

    return (
        <div
            title={online ? `${pending} sale(s) syncing` : `Offline — ${pending} sale(s) queued locally`}
            className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold border ${online ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}
        >
            {online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {online ? `Syncing (${pending})` : `Offline (${pending})`}
        </div>
    );
}

function ReportResult({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const [data, setData] = useState<any>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        api.tills.getReport(sessionId)
            .then(setData)
            .catch(err => {
                console.error(err);
                toast.error('Failed to load session report');
                onClose();
            })
            .finally(() => setLoading(false));
    }, [sessionId, onClose]);

    if (loading) return <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center text-white font-semibold">Loading Report...</div>;
    if (!data) return null;

    return <TillReport data={data} onClose={onClose} />;
}
