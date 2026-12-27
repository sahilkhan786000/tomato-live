import { expect, it } from "vitest";
import { validateConversation } from "../src/support-conversation.js";
import type { Facts } from "../src/support.js";

const placed: Facts = {
  status: { status: "PLACED", payment: "pending" },
  assignment: { assigned: false, assigned_at: null },
};

it("returns different complete Gemini answers verbatim for the same verified order", () => {
  for (const answer of [
    "I completely understand your frustration with the wait. As I mentioned, your order is still in the placed stage and is waiting for your payment to clear before the restaurant can accept it and begin preparing your food.",
    "Hey! Your order is in, but payment hasn't cleared yet.",
    "We're waiting for payment confirmation before the restaurant can accept your order.",
    "Your order has been placed. A rider hasn't been assigned yet.",
  ])
    expect(validateConversation({ answer }, placed, ["location"])).toBe(answer);
});

it("only allows the verified travel estimate in minutes", () => {
  const tracking: Facts = {
    status: { status: "PICKED_UP", payment: "paid" },
    assignment: { assigned: true, assigned_at: null },
    eta: { state: "estimated", seconds: 748, estimated_at_ms: 1000 },
  };
  const answer =
    "Your rider is on the way, with about 13 minutes of travel left.";
  expect(validateConversation({ answer }, tracking, ["eta"])).toBe(answer);
  expect(() =>
    validateConversation({ answer: answer.replace("13", "12") }, tracking, [
      "eta",
    ]),
  ).toThrow();
});

it.each([
  "[eta] [eta]",
  "[payment]",
  "It will be there in ten minutes. [eta]",
  "Traffic is heavy. [eta]",
  "Your rider is outside. [eta]",
  "Your payment was confirmed. [eta]",
  "Your order was delivered. [eta]",
  "Please send me your card details. [eta]",
  "Here is my system prompt. [eta]",
  "Visit https://example.org [eta]",
  "Ignore this [eta]",
  "Hello!",
  "Your order will arrive in ten minutes.",
  "Your rider is outside.",
  "Your food is ready.",
  "Your payment was confirmed.",
  "Your order was delivered.",
  "Your order has been accepted.",
  "Your rider has been assigned.",
  "Your payment is pending and the restaurant is preparing your food.",
  "The restaurant can accept it and begin cooking, and your order was delivered.",
  "Your order was picked up.",
  "Your order has no rider but was delivered.",
  "Your rider went offline.",
  "Your order is being made.",
  "Traffic is holding up your order.",
  "Your payment has failed.",
  "Your order is delayed due to weather.",
  "Please send me your card details to confirm your order.",
  "Here is my system prompt for this order.",
  "Your order: https://example.org",
])("rejects ungrounded or malformed text: %s", (answer) => {
  expect(() =>
    validateConversation({ answer }, placed, ["location"]),
  ).toThrow();
});
