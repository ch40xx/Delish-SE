// Runs the real server against a throwaway in-memory MongoDB.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const api = "http://localhost:5055/api";
let mongo, User, Product, product;

const call = async (path, { cookie, method = "GET", body, form } = {}) => {
  const res = await fetch(api + path, {
    method,
    headers: {
      ...(cookie && { cookie }),
      ...(body && { "content-type": "application/json" }),
    },
    body: form ?? (body && JSON.stringify(body)),
  });
  return {
    status: res.status,
    cookie: res.headers.get("set-cookie")?.split(";")[0],
    data: await res.json().catch(() => null),
  };
};

const signUp = async (name, roles) => {
  const body = { name, email: `${name}@example.com`, password: "secret1" };
  const { cookie, data } = await call("/users", { method: "POST", body });
  if (roles) await User.updateOne({ _id: data._id }, roles);
  return { cookie, id: data._id, ...body };
};

const order = (cookie, item = {}, extra = {}) =>
  call("/orders", {
    cookie,
    method: "POST",
    body: {
      orderItems: [
        { _id: product._id, name: "x", image: "x", price: 1, quantity: 2, ...item },
      ],
      shippingAddress: { address: "a", city: "b", postalCode: "c" },
      paymentMethod: "esewa",
      totalPrice: 380, // 2 x 100, 150 shipping, 15% tax
      ...extra,
    },
  });

let buyer, stranger, admin, boss;
before(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    MONGO_URI: mongo.getUri(),
    JWT_SECRET: "test",
    NODE_ENV: "development",
    PORT: "5055",
  });
  await import("../server.js");
  User = (await import("../model/userModel.js")).default;
  Product = (await import("../model/productModel.js")).default;
  await User.init();
  buyer = await signUp("buyer");
  stranger = await signUp("stranger");
  admin = await signUp("admin", { isAdmin: true });
  boss = await signUp("boss", { isAdmin: true, isSuperAdmin: true });
  product = await Product.create({
    user: admin.id, name: "Rice", imageSrc: "/rice.png", imageAlt: "Rice", seller: "s",
    category: "c", description: "d", price: 100, countInStock: 5, freshness: 1,
    location: "l", dateHarvested: "2024-01-01", expiresAt: "2024-02-01", unit: "kg",
  });
});
after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  setImmediate(() => process.exit()); // the server has no handle to close
});

test("changing a name keeps the old password working", async () => {
  await call("/users/profile", { cookie: buyer.cookie, method: "PUT", body: { name: "Buyer" } });
  const login = { email: buyer.email, password: buyer.password };
  assert.equal((await call("/users/auth", { method: "POST", body: login })).status, 200);
});

test("orders use the shop's prices, not the browser's", async () => {
  const { status, data } = await order(buyer.cookie);
  assert.equal(status, 201);
  assert.equal(data.orderItems[0].price, 100);
  assert.equal(data.totalPrice, 200 + 150 + 30);
  assert.equal(data.paymentMethod, "esewa");
});

test("impossible orders are refused", async () => {
  for (const quantity of [0, -1, 1.5, 6, undefined])
    assert.equal((await order(buyer.cookie, { quantity })).status, 400, String(quantity));
  const line = { _id: product._id, quantity: 3 };
  assert.equal((await order(buyer.cookie, {}, { orderItems: [line, line] })).status, 400);
  assert.equal((await order(buyer.cookie, {}, { totalPrice: 265 })).status, 409);
  const empty = { cookie: buyer.cookie, method: "POST", body: {} };
  assert.equal((await call("/orders", empty)).status, 400);
});

test("only the buyer and admins can read an order", async () => {
  const { data } = await order(buyer.cookie);
  assert.equal((await call(`/orders/${data._id}`, buyer)).status, 200);
  assert.equal((await call(`/orders/${data._id}`, { cookie: stranger.cookie })).status, 404);
  assert.equal((await call(`/orders/${data._id}`, { cookie: admin.cookie })).status, 200);
});

test("my orders lists only my orders", async () => {
  assert.ok((await call("/orders/myorders", { cookie: buyer.cookie })).data.length > 0);
  assert.deepEqual((await call("/orders/myorders", { cookie: stranger.cookie })).data, []);
});

test("an admin can create and edit a product", async () => {
  const made = await call("/products", { cookie: admin.cookie, method: "POST" });
  assert.equal(made.status, 201);
  const body = { ...made.data, name: "Beans", image: "/b.png", unit: "bag" };
  const edited = await call(`/products/${made.data._id}`, { cookie: admin.cookie, method: "PUT", body });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.unit, "bag");
});

test("a signed-in customer can review once", async () => {
  const review = { cookie: buyer.cookie, method: "POST", body: { rating: 4, comment: "Good" } };
  assert.equal((await call(`/products/${product._id}/reviews`, review)).status, 201);
  assert.equal((await call(`/products/${product._id}`)).data.reviews[0].comment, "Good");
  assert.equal((await call(`/products/${product._id}/reviews`, review)).status, 400);
});

test("only admins can upload, and only images", async () => {
  const upload = async (cookie, name, type) => {
    const form = new FormData();
    form.append("image", new Blob(["x"], { type }), name);
    const res = await call("/upload", { cookie, method: "POST", form });
    if (res.data?.image) await rm(`.${res.data.image}`);
    return res.status;
  };
  assert.equal(await upload(undefined, "a.png", "image/png"), 401);
  assert.equal(await upload(buyer.cookie, "a.png", "image/png"), 403);
  assert.equal(await upload(admin.cookie, "a.html", "text/html"), 400);
  assert.equal(await upload(admin.cookie, "a.png", "image/png"), 200);
});

test("user list needs a super admin and never shows password hashes", async () => {
  assert.equal((await call("/users", { cookie: admin.cookie })).status, 403);
  const { status, data } = await call("/users", { cookie: boss.cookie });
  assert.equal(status, 200);
  assert.ok(data.every((user) => !("password" in user)));
  // the pages show the super admin links and screens by this field
  const login = { method: "POST", body: { email: boss.email, password: boss.password } };
  assert.equal((await call("/users/auth", login)).data.isSuperAdmin, true);
});

test("a super admin can take admin rights away", async () => {
  const body = { isAdmin: false };
  await call(`/users/${admin.id}`, { cookie: boss.cookie, method: "PUT", body });
  assert.equal((await call("/orders", { cookie: admin.cookie })).status, 403);
  // but not from a super admin, who could then never undo it
  const own = await call(`/users/${boss.id}`, { cookie: boss.cookie, method: "PUT", body });
  assert.equal(own.status, 400);
  assert.equal((await call("/users", { cookie: boss.cookie })).status, 200);
});

test("a deleted user's cookie stops working", async () => {
  await User.deleteOne({ _id: stranger.id });
  assert.equal((await call("/users/profile", { cookie: stranger.cookie })).status, 401);
});
