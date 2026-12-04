import assert from "node:assert/strict";
import { parsePetpoojaOrder } from "../supabase/functions/petpooja-webhook/parse.ts";

// Shape similar to Petpooja's order push (properties → Restaurant / Customer / Order / OrderItem)
const nested = {
  token: "",
  properties: {
    Restaurant: { details: { restID: "xyz123", res_name: "My Cafe" } },
    Customer: { details: { name: "Ravi", phone: "+91 98765 43210" } },
    Order: { details: { orderID: "A-1001", order_type: "Dine In", total: "540.00", status: "Success", created_on: "2026-12-03 20:15:00" } },
    OrderItem: { details: [{ name: "Paneer Tikka", price: "280", quantity: "1" }] },
  },
};
let p = parsePetpoojaOrder(nested);
assert.equal(p.orderId, "A-1001");
assert.equal(p.phone, "+91 98765 43210");
assert.equal(p.name, "Ravi");
assert.equal(p.amount, 540);
assert.equal(p.status, "completed");
assert.equal(p.source, "Dine In");
assert.equal(p.petpoojaRestaurantId, "xyz123");
assert.equal(p.items.length, 1);
assert.equal(p.orderedAt, "2026-12-03T14:45:00.000Z"); // IST → UTC

// Flat shape with cancellation
p = parsePetpoojaOrder({ order_id: 77, customer_phone: "9876543210", grand_total: 300, order_status: "Cancelled" });
assert.equal(p.orderId, "77");
assert.equal(p.phone, "9876543210");
assert.equal(p.status, "cancelled");

// Missing order ID → error
assert.throws(() => parsePetpoojaOrder({ foo: 1 }), /No order ID/);

console.log("parser tests passed");
