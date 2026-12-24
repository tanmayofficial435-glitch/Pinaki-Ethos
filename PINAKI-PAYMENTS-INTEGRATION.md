# Pinaki Payments bridge in Pinaki Ethos

## What is implemented

`POST /api/payment-intents` is a server-side, authenticated bridge from Pinaki Ethos to the Pinaki Payments API. It uses trusted server-side token-pack pricing, sends the merchant key only from the Ethos server, and derives an idempotency key from the authenticated Clerk user plus a validated checkout operation ID.

The route intentionally accepts only `pp_test_` credentials and only returns a preview intent. It does not expose a checkout URL, collect funds, mark a payment successful, or credit tokens.

## Server environment

Configure these as server-only Vercel environment variables after an authorised Pinaki Payments test merchant and key have been issued:

- `PINAKI_PAYMENTS_API_URL`: HTTPS base URL of the approved Pinaki Payments Worker.
- `PINAKI_PAYMENTS_API_KEY`: merchant test API key with `payments:create` scope.

Never use a `NEXT_PUBLIC_` prefix, return the key to the browser, or commit either value.

## Request

The signed-in browser calls the Ethos route with its Clerk session token as a bearer token:

```http
POST /api/payment-intents
Authorization: Bearer <Clerk session JWT>
Content-Type: application/json

{
  "tokens": 500,
  "operationId": "checkout-operation-1234"
}
```

The server chooses the price from its fixed pack table. The browser cannot submit the amount. The bridge then calls `POST /api/v1/payments` server-to-server with integer paise, INR, and an idempotency key scoped to the authenticated user.

## Response and limitations

Successful response includes `testMode: true`, `previewOnly: true`, and a payment intent in `created` state. It explicitly states that no money was collected and no tokens were credited.

The existing UPI-reference/manual-review flow remains separate. The test intent does not create a UPI QR or payment URL and must never be presented as a real payment option. Do not activate subscriptions or tokens from this route.

## Required before use

1. Create/activate the merchant through the Pinaki Payments management console.
2. Issue a test API key with only `payments:create`.
3. Configure the two server-only Vercel variables in a non-production preview environment.
4. Confirm the key is a test key and the endpoint is the intended HTTPS Worker URL.
5. Test authentication, same-origin enforcement, pack pricing, idempotency replay, and failure handling.
6. Keep this route disabled from customer-facing checkout until an actual provider integration exists.

Live UPI checkout requires provider onboarding, a provider-specific adapter, native webhook verification, payment status retrieval, reconciliation and refund support. Those are not implemented by this preview bridge.
