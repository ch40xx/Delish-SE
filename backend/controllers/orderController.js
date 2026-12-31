import asyncHandler from "../middleware/asyncHandler.js";
import Order from "../model/orderModel.js";
import Product from "../model/productModel.js";

const money = (amount) => Math.round(amount * 100) / 100;

// @desc    Create a new order
// @route   POST api/orders
// @access  Private
const addOrderItems = asyncHandler(async (req, res) => {
  const { orderItems, shippingAddress, paymentMethod } = req.body;

  if (!Array.isArray(orderItems) || orderItems.length === 0) {
    res.status(400);
    throw new Error("No order items");
  } else {
    const products = await Product.find({
      _id: { $in: orderItems.map((item) => String(item._id)) },
    });

    const ordered = new Map(); // the same product can be on several lines

    // Names and prices come from the database: the browser's copy can be edited.
    const items = orderItems.map((item) => {
      const product = products.find((p) => p.id === item._id);
      const quantity = Number(item.quantity);
      const total = (ordered.get(item._id) ?? 0) + quantity;
      ordered.set(item._id, total);
      if (
        !product ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        total > product.countInStock
      ) {
        res.status(400);
        throw new Error(`${product?.name ?? "An item"} is not available`);
      }
      return {
        product: product._id,
        name: product.name,
        image: product.imageSrc,
        price: product.price,
        quantity,
      };
    });

    // The same sums as frontend/src/utils/cartUtils.js
    const itemsPrice = money(
      items.reduce((sum, item) => sum + item.price * item.quantity, 0)
    );
    const shippingPrice = itemsPrice > 1000 ? 0 : 150;
    const taxPrice = money(0.15 * itemsPrice);
    const totalPrice = money(itemsPrice + shippingPrice + taxPrice);

    if (Number(req.body.totalPrice) !== totalPrice) {
      res.status(409);
      throw new Error(
        "Prices have changed. Add the items to your cart again to see the new total."
      );
    }

    const order = new Order({
      orderItems: items,
      user: req.user._id,
      shippingAddress,
      paymentMethod,
      itemsPrice,
      shippingPrice,
      taxPrice,
      totalPrice,
    });

    const createdOrder = await order.save();
    res.status(201).json(createdOrder);
  }
});

// @desc    Get logged in users orders
// @route   GET api/orders/myorders
// @access  Private
const getMyOrders = asyncHandler(async (req, res) => {
  const orders = await Order.find({ user: req.user._id });
  res.status(200).json(orders);
});

// @desc    Get order by id
// @route   GET api/orders/:id
// @access  Private
const getOrdersById = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id).populate(
    "user",
    "name email"
  );

  // order.user is null once that customer's account is deleted
  if (!order || !(req.user.isAdmin || order.user?._id.equals(req.user._id))) {
    res.status(404);
    throw new Error("Order not found");
  }
  res.status(200).json(order);
});

// @desc    Update order to paid
// @route   PUT api/orders/:id/pay
// @access  Private
const updateOrderToPaid = asyncHandler(async (req, res) => {
  res.send("update order to paid");
});

// @desc   Update order to delivered
// @route  PUT api/orders/:id/deliver
// @access Private/Admin
const updateOrderToDelivered = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);

  if (order) {
    order.isDelivered = true;
    order.deliveredAt = Date.now();
    const updatedOrder = await order.save();
    res.status(200).json(updatedOrder);
  } else {
    res.status(404);
    throw new Error("Order not found");
  }
});

// @desc    Get all orders
// @route   GET api/orders
// @access  Private/Admin
const getOrders = asyncHandler(async (req, res) => {
  const orders = await Order.find({}).populate("user", "id name");
  res.status(200).json(orders);
});

export {
  addOrderItems,
  getMyOrders,
  getOrdersById,
  updateOrderToPaid,
  updateOrderToDelivered,
  getOrders,
};
