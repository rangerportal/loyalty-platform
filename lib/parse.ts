// Turns a Petpooja order payload into the fields our database needs.
//
// Petpooja's exact payload depends on which integration they enable for you
// (POS order push, online-ordering callback, etc.), so this reader checks the
// common shapes. Every raw payload is also saved in `webhook_events`, so once
// Petpooja gives you real samples you can adjust the field names here.

export interface ParsedOrder {
  petpoojaRestaurantId: string | null;
  orderId: string;
  phone: string | null;
  name: string | null;
  amount: number;
  status: "completed" | "cancelled";
  source: string | null;
  items: unknown[];
  orderedAt: string | null; // ISO timestamp
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

// Case-insensitive lookup of the first key that exists
function pick(o: unknown, ...keys: string[]): unknown {
  if (!isObj(o)) return undefined;
  const lower = new Map(Object.keys(o).map((k) => [k.toLowerCase(), k]));
  for (const k of keys) {
    const real = lower.get(k.toLowerCase());
    if (real !== undefined && o[real] !== null && o[real] !== "") return o[real];
  }
  return undefined;
}

const str = (v: unknown) => (v === undefined || v === null ? null : String(v).trim() || null);
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

const CANCEL_WORDS = ["cancel", "reject", "void", "deleted", "refund"];

// Petpooja timestamps are usually "YYYY-MM-DD HH:mm:ss" in IST
function toIso(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(:\d{2})?)$/);
  const d = m ? new Date(`${m[1]}T${m[2]}${m[3] ? "" : ":00"}+05:30`) : new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export function parsePetpoojaOrder(payload: unknown): ParsedOrder {
  // Unwrap common envelopes: { properties: {...} }, { data: {...} }, { body: {...} }
  let root: unknown = payload;
  for (const key of ["properties", "data", "body"]) {
    const inner = pick(root, key);
    if (isObj(inner)) root = inner;
  }

  const order = pick(root, "Order", "order", "OrderDetails", "order_details") ?? root;
  const customerOuter = pick(root, "Customer", "customer", "CustomerDetails", "customer_details");
  const customer = isObj(pick(customerOuter, "details"))
    ? pick(customerOuter, "details")
    : customerOuter ?? root;
  const restaurant = pick(root, "Restaurant", "restaurant");
  const orderInner = isObj(pick(order, "details")) ? pick(order, "details") : order;

  const orderId = str(
    pick(orderInner, "orderID", "order_id", "orderId", "id", "bill_no", "billNo", "invoice_no") ??
      pick(root, "orderID", "order_id"),
  );
  if (!orderId) throw new Error("No order ID found in payload");

  const statusRaw = (str(pick(orderInner, "status", "order_status", "orderStatus") ?? pick(root, "status", "event")) ?? "")
    .toLowerCase();

  const restDetails = isObj(pick(restaurant, "details")) ? pick(restaurant, "details") : restaurant;

  const itemsRaw = pick(root, "OrderItem", "order_items", "items", "OrderItems") ?? pick(orderInner, "items");

  return {
    petpoojaRestaurantId: str(
      pick(restDetails, "restID", "res_id", "restaurant_id", "menusharingcode") ?? pick(root, "restID", "restaurant_id"),
    ),
    orderId,
    phone: str(pick(customer, "phone", "mobile", "phone_number", "contact", "customer_phone")),
    name: str(pick(customer, "name", "customer_name", "first_name")),
    amount: num(pick(orderInner, "total", "grand_total", "net_amount", "order_total", "amount", "bill_amount")),
    status: CANCEL_WORDS.some((w) => statusRaw.includes(w)) ? "cancelled" : "completed",
    source: str(pick(orderInner, "order_from", "order_type", "source", "orderType", "sub_order_type")),
    items: Array.isArray(itemsRaw) ? itemsRaw : isObj(itemsRaw) && Array.isArray(pick(itemsRaw, "details"))
      ? (pick(itemsRaw, "details") as unknown[])
      : [],
    orderedAt: toIso(pick(orderInner, "created_on", "order_date", "created_at", "date", "bill_date")),
  };
}
