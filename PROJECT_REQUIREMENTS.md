# StockFlow — Project Requirements

## 1. Project Overview

**StockFlow** is a warehouse and supply chain management platform. It tracks and controls the movement of goods between **suppliers**, **warehouses** and **customers** for one company with multiple warehouses.

### Core Workflow

```text
Admin Sets Up Company, Warehouses, Locations and Users
        ↓
Products and Suppliers Added
        ↓
Purchase Order Created → Approved → Sent to Supplier
        ↓
Supplier Confirms Delivery Date
        ↓
Goods Received (GRN) → Putaway to Bin
        ↓
Customer Order → Confirmed → Stock Reserved
        ↓
Pick → Pack → Dispatch (Challan + Invoice)
        ↓
Driver Delivers with Proof
        ↓
Payment Recorded → Order Completed
```

Stock transfers, adjustments, alerts, reports and forecasts run alongside this flow.

## 2. User Roles

- `ADMIN`
- `PURCHASE_MANAGER`
- `WAREHOUSE_MANAGER`
- `WAREHOUSE_STAFF`
- `SALES_OFFICER`
- `DRIVER`
- `SUPPLIER` (portal)
- `CUSTOMER` (portal)

### Admin

Controls the whole system: company settings, users and roles, warehouses, locations, categories and units. Can also perform purchasing, sales and approval actions, and views all reports.

### Purchase Manager

Manages products, suppliers and supplier prices. Creates, approves, sends, cancels and closes purchase orders, rates suppliers, and uses forecast suggestions.

### Warehouse Manager

Supervises assigned warehouses: views stock, reviews receiving problems, approves transfers and dispatch, assigns drivers and adjusts stock with a reason.

### Warehouse Staff

Receives goods, does putaway, requests transfers, picks, scans barcodes and packs.

### Sales Officer

Manages customers and sales orders, confirms orders, manages invoices and records payments.

### Driver

Views own deliveries, updates shipment status and uploads proof of delivery.

### Supplier

Views own purchase orders and confirms delivery dates.

### Customer

Places orders, tracks shipments, views own invoices and pays them online.

## 3. Authentication and Authorization

There is **no public registration**.

```text
Authorised user creates the account
        ↓
Invitation email with a one-time link (valid 24 hours)
        ↓
User sets a password → status = ACTIVE
        ↓
Login → access token + refresh token (HTTP-only cookies)
```

- The first Admin is seeded.
- Admin creates any account. A Purchase Manager can invite suppliers. A Sales Officer can invite customers.
- Forgot password sends a one-time code valid for 10 minutes.
- User statuses: `INVITED`, `ACTIVE`, `BLOCKED`.
- A blocked user cannot log in, and active sessions end immediately.
- Users are never deleted.

Every protected operation must verify authentication, role, resource ownership and warehouse assignment.

## 4. Profiles

Identity fields (`name`, `email`, `profileImage`) live on `User` for every role.

| Profile | Holds |
|---|---|
| Staff (all internal roles) | Phone, employee code, assigned warehouses |
| Driver | Staff fields plus vehicle number and licence number |
| Supplier | Company name, contact person, phone, address, payment terms, average rating |
| Customer | Name or business, phone, billing address, delivery addresses |

Managers, staff and drivers only see data of assigned warehouses. Suppliers and customers only see their own records.

## 5. Products, Categories and Units

A product has: SKU (unique, fixed once stock exists), barcode (optional, unique), name, category, unit, sale price, batch/expiry tracking flag (fixed once stock exists) and an active flag. Reorder level and safety stock are set per product per warehouse. An inactive product cannot be added to new orders.

## 6. Suppliers

A supplier can supply many products. Each link holds unit price and lead time in days. After a PO is closed, the Purchase Manager may give one rating (1 to 5) with a comment.

## 7. Warehouse Management

```text
Warehouse (Dhaka)
└── Zone
    └── Rack
        └── Shelf
            └── Bin (code, capacity)
```

Stock is always held in a bin. Putaway cannot exceed bin capacity. A location holding stock cannot be removed.

**Capacity view:** the location list and every bin selector show capacity, used quantity and free space for each bin. Used quantity counts both good and damaged stock, the same way the capacity check does. `usedQuantity` and `freeSpace` are returned on every BIN location row (`capacity` and `freeSpace` are `null` when capacity is unlimited).

## 8. Inventory Model

| Quantity | Meaning |
|---|---|
| On hand | Good units physically in the warehouse |
| Damaged | Damaged units held in a bin. Counted separately, never part of on hand |
| Reserved | Promised to a sales order or approved transfer |
| Available | On hand − reserved. Expired batches count as 0 |
| In transit | Sent between warehouses, not yet received |
| Incoming | Ordered from suppliers, not yet received |

Every change creates a permanent `StockMovement` record with product, batch, bin, quantity, type, source document, user and time. Movement types: `RECEIPT`, `TRANSFER_OUT`, `TRANSFER_IN`, `DISPATCH`, `RETURN`, `ADJUSTMENT`.

## 9. Date and Time Rules

- Store timestamps as PostgreSQL `timestamptz` in UTC. Display in Asia/Dhaka time.
- A PO expected date and a delivery date cannot be in the past when set.
- Expired goods arriving at receiving are recorded as damaged.
- A batch expiring within 30 days raises an alert.
- The batch that expires first is picked first. Expired batches cannot be reserved.

## 10. Stock Conflict Rules

```text
requested quantity <= available quantity
```

must be true for every reservation.

Example: available is 10. Two officers confirm orders for 7 each at the same moment. One succeeds and the other receives `409 Insufficient stock`.

- Reservation runs in one database transaction with row locking.
- An order or transfer is reserved in full or not at all.
- No stock quantity may become negative.

## 11. Purchase Order System

```text
DRAFT → APPROVED → SENT → PARTIALLY_RECEIVED → RECEIVED → CLOSED
                                            ↘ CANCELLED (only before first GRN)
```

- A PO has one supplier, one destination warehouse and one or more items.
- Nobody can approve their own PO.
- Rejection needs a reason and returns the PO to `DRAFT`.
- Only a `DRAFT` PO can be edited.
- Sending emails the supplier a PDF.
- A `PARTIALLY_RECEIVED` PO can be closed with a reason.

## 12. Goods Receiving and Putaway

- A GRN requires a `SENT` or `PARTIALLY_RECEIVED` PO.
- Each item records accepted, damaged and short quantity, plus batch and expiry for tracked products.
- Accepted quantity across all GRNs cannot exceed the ordered quantity.
- Accepted stock becomes available on submission, but can be picked only after putaway.
- Damaged goods are never available for sale.
- A GRN with damaged or short items is reviewed by the Warehouse Manager.
- **Putaway suggestion:** for each accepted item the system suggests a destination bin. Only active bins of the GRN's warehouse with enough free space qualify. Order of preference:
  1. A bin already holding the same product and batch.
  2. A bin already holding the same product.
  3. An empty bin.
  4. Any other bin with enough free space.
- Staff may accept the suggestion or choose another bin. If no single bin can take the quantity, the system suggests a split across bins.

## 13. Stock Transfer

```text
REQUESTED → APPROVED → IN_TRANSIT → RECEIVED
         ↘ REJECTED
         ↘ CANCELLED (before IN_TRANSIT)
```

Approval reserves stock at the source. Dispatch removes it from the source. Receipt adds it to the destination. Differences are recorded with a reason. Source and destination must differ.

## 14. Sales Order System

```text
PENDING → CONFIRMED → PICKING → PACKED → DISPATCHED → DELIVERED
                                                  ↘ RETURNED
        ↘ CANCELLED (before DISPATCHED)
```

- One order is fulfilled from one warehouse.
- `PENDING` reserves nothing. `CONFIRMED` reserves all items.
- `PICKING` starts with the first barcode scan.
- A customer can cancel before picking. A Sales Officer can cancel before dispatch.

### 14.1 Cancellation Rules

| Cancelled by | Allowed until | Stock effect |
|---|---|---|
| Customer | Before `PICKING` | Reservation released |
| Sales Officer or Admin | Before `DISPATCHED` | Reservation released; picked items go back to bins |

A reason and the cancelling user are recorded. A dispatched order cannot be cancelled; it follows the failed delivery process.

## 15. Shipment and Delivery

```text
PACKED → DISPATCHED → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED
                                                   ↘ FAILED → DISPATCHED (rescheduled)
                                                            → RETURNED
```

| Status | Set by | Requirement |
|---|---|---|
| `PACKED` | Warehouse Staff | All items picked |
| `DISPATCHED` | Warehouse Manager or Admin | Driver assigned |
| `IN_TRANSIT` | Driver | |
| `OUT_FOR_DELIVERY` | Driver | |
| `DELIVERED` | Driver | Signature or photo |
| `FAILED` | Driver | Reason |
| `RETURNED` | Warehouse Manager | Goods checked |

Stock is deducted at dispatch. Good returned items are added back; damaged ones are recorded as damaged.

## 16. Invoices and Payments

- A challan and an invoice are created at dispatch.
- **Delivery challan document:** the challan can be downloaded as a PDF and printed. It shows the challan number, order number, date, warehouse, customer, delivery address, driver and vehicle, items with batch and quantity, and signature lines. It shows no prices. It is available after dispatch.
- Staff (Sales Officer or Admin) record cash, bank transfer or mobile banking payments by hand. Bank transfer and mobile banking need a reference.
- Invoices can also be paid online through Stripe Checkout. Customers can pay only through Stripe.
- Invoice statuses: `UNPAID`, `PARTIALLY_PAID`, `PAID`, `VOID`.
- A payment cannot exceed the outstanding balance.
- An invoice of a returned order is voided. Money already paid is flagged for manual refund.

### 16.1 Stripe Payments

```text
Start payment → PENDING → Stripe Checkout → signed webhook → SUCCEEDED or FAILED
SUCCEEDED → PARTIALLY_REFUNDED → REFUNDED
```

- Only the signed Stripe webhook marks an online payment as paid, never the browser redirect.
- The same payment request or webhook received twice must not charge or record twice.
- A void invoice cannot be paid. If money arrives for a void invoice, or exceeds the balance, the invoice is flagged for refund.
- A Sales Officer or Admin can refund a Stripe payment in full or in part. Customers cannot issue refunds.
- Refunds of manual payments are handled outside the system.
- The currency is set by `STRIPE_CURRENCY`. Without Stripe keys, online payment is unavailable and manual payment still works.

## 17. Stock Adjustment

Only a Warehouse Manager or Admin can adjust stock, always with a reason. If a count is lower than the reserved quantity, affected orders are flagged.

## 18. Receiving Problems and Failed Deliveries

| Problem | Raised by | Resolved by | Record |
|---|---|---|---|
| Short or damaged goods | Warehouse Staff via GRN | Warehouse Manager | Review note, photos |
| Transfer difference | Receiver | Warehouse Manager | Reason, adjustment |
| Failed delivery | Driver | Warehouse Manager | Reason, new date or return |

## 19. Alerts and Notifications

Types: `STOCK`, `EXPIRY`, `PURCHASE`, `TRANSFER`, `SALES`, `SHIPMENT`, `SYSTEM`.

Alerts appear in the app in real time. Low-stock and expiry alerts are also emailed. A low-stock alert fires when available falls below the reorder level and is not repeated until stock recovers.

## 20. Reports and Forecasting

Reports: current stock, stock movement, dead stock (no sales in 90 days), expiry, purchases, sales and supplier performance. All can be exported to Excel or PDF.

**Report charts:** report screens show a chart above the table, using the same filters as the table and covering all matching rows, not only the current page. The report response includes a `chart` object (`{ type, labels, series: [{ name, data }] }`) for the four charted reports.

| Report | Chart |
|---|---|
| Stock movement | Quantity in and out over time |
| Purchases | Purchase value over time |
| Sales | Sales value over time |
| Supplier performance | On-time and late deliveries by supplier |

```text
forecast = expected sales over the next 30 days
suggested order = max(0, expected sales over (lead time + 30 days) + safety stock − available − incoming)
```

The forecast uses weekly sales (Dhaka days) for up to two years:

- It tries a plain average, a fading trend and the same season last year, tests each on past weeks and uses a more complex one only when it is clearly more accurate.
- Products that sell in fewer than half of the weeks use a longer average.
- A single unusually large week is capped, so one bulk order does not raise every later order.
- Demand in past Ramadans is compared with the normal weeks before them, and the difference is applied to coming Ramadan weeks.
- Lead time is the supplier's measured time from order to receipt, or the promised time when there is no history.

Each row also shows the method, a confidence level based on the past test, the recent change and the days of stock left. Products with less than 4 weeks of history show "not enough data". The system never approves or sends an order by itself. The AI Restock Agent may create draft orders only (section 34).

## 21. Media Storage

Cloudinary may be used for profile images, product images, damage photos and delivery proof. The database stores URLs only.

## 22. Core Business Rules

1. No public registration.
2. Every request is checked for role and warehouse scope.
3. Nobody approves their own purchase order.
4. A GRN needs a sent purchase order.
5. Receiving cannot exceed the ordered quantity.
6. Stock never goes negative.
7. Reservation is all or nothing.
8. Every stock change is logged and transactional.
9. Expired stock cannot be sold.
10. Delivery needs proof; failure needs a reason.
11. Invalid status transitions are rejected.
12. History is cancelled or voided, never deleted.

## 23. Time-Sensitive and Concurrent Cases

The backend must handle:

- Two orders reserving the same last units.
- A PO approved while another user is editing it.
- Two GRNs submitted for the same PO at once.
- Cancellation requested after picking has started.
- A batch expiring between reservation and picking (pick is refused and another batch assigned).
- A user blocked while logged in.
- The same dispatch or payment request sent twice.

## 24. Database Architecture

PostgreSQL with Prisma ORM and Prisma Migrate.

```text
Access
    └── User, StaffProfile, UserWarehouse
Setup
    └── Company, Warehouse, Location, Category, Unit
Catalog
    └── Product, ReorderLevel, Supplier, SupplierProduct, SupplierRating
Inventory
    └── Batch, Inventory, StockReservation, StockMovement
Purchasing
    └── PurchaseOrder, PurchaseOrderItem, GRN, GRNItem
Transfer
    └── Transfer, TransferItem
Sales
    └── Customer, SalesOrder, SalesOrderItem
Delivery
    └── Shipment, ShipmentStatusHistory
Billing
    └── Invoice, Payment
Communication
    └── Notification
AI
    └── AgentRun, AgentStep, Anomaly, CopilotConversation, CopilotMessage
```

## 25. Core Relationships

```text
Warehouse
├── Locations → Inventory → Product, Batch
├── Purchase Orders → Items, GRNs
└── Sales Orders → Items, Shipment, Invoice → Payments

Supplier ── Supplier Products, Purchase Orders, Ratings
Customer ── Sales Orders
Driver ──── Shipments
```

## 26. API Architecture

Base path: `/api/v1` (local: `http://localhost:5000/api/v1`)

```text
Routes → Middleware → Controller → Service → Prisma → PostgreSQL
```

Middleware handles authentication, authorization, validation, uploads, rate limiting and errors. Controllers stay thin. Services hold business rules and transactions.

## 27. API Endpoints Reference

Access codes: **A** Admin, **PM** Purchase Manager, **WM** Warehouse Manager, **WS** Warehouse Staff, **SO** Sales Officer, **DR** Driver, **SUP** Supplier, **CUS** Customer.

### Auth (`/api/v1/auth`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/login` | Public | Log in |
| POST | `/set-password` | Invite link | Set first password |
| POST | `/refresh-token` | Refresh cookie | New access token |
| POST | `/logout` | All | Log out |
| POST | `/forgot-password` | Public | Email a code |
| POST | `/reset-password` | Public | Reset with code |
| PATCH | `/change-password` | All | Change password |
| GET | `/me` | All | Current user |

### Users (`/api/v1/users`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/` | A | Create user |
| GET | `/` | A | List users |
| GET | `/:id` | A | User details |
| PATCH | `/:id` | A | Update role or warehouses |
| PATCH | `/:id/status` | A | Block or unblock |
| POST | `/:id/resend-invite` | A | Resend invitation |
| PATCH | `/me/profile` | All | Update own profile |
| PATCH | `/me/profile-image` | All | Upload image |

### Setup

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET, PATCH | `/company` | A | Company details |
| GET | `/warehouses` | A, PM, WM, WS, SO | List |
| POST | `/warehouses` | A | Create |
| PATCH | `/warehouses/:id` | A | Update |
| GET | `/warehouses/:id/locations` | A, WM, WS | List locations |
| POST | `/warehouses/:id/locations` | A | Add location |
| PATCH, DELETE | `/locations/:id` | A | Update, remove empty location |
| GET | `/categories`, `/units` | A, PM, WM, WS, SO | List |
| POST | `/categories`, `/units` | A | Create |
| PATCH | `/categories/:id`, `/units/:id` | A | Update |

### Products and Inventory

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/products` | A, PM, WM, WS, SO, CUS | List (no cost data for customers) |
| POST | `/products` | A, PM | Create |
| GET | `/products/:id` | A, PM, WM, WS, SO, CUS | Details |
| PATCH | `/products/:id` | A, PM | Update or deactivate |
| GET | `/products/barcode/:code` | A, WM, WS | Barcode lookup |
| PUT | `/products/:id/reorder-levels` | A, PM | Reorder and safety stock |
| GET | `/inventory` | A, PM, WM, WS, SO | View stock |
| GET | `/inventory/movements` | A, WM | Movement log |
| POST | `/inventory/adjustments` | A, WM | Adjust stock |

### Suppliers and Purchase Orders

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/suppliers` | A, PM | Create and invite |
| GET | `/suppliers` | A, PM | List |
| GET, PATCH | `/suppliers/:id` | A, PM | View, update |
| PUT | `/suppliers/:id/products` | A, PM | Prices and lead times |
| GET | `/purchase-orders` | A, PM, WM, WS, SUP | List |
| POST | `/purchase-orders` | A, PM | Create draft |
| GET | `/purchase-orders/:id` | A, PM, WM, WS, SUP | Details |
| PATCH | `/purchase-orders/:id` | A, PM | Edit draft |
| PATCH | `/purchase-orders/:id/approve` | A, PM | Approve |
| PATCH | `/purchase-orders/:id/reject` | A, PM | Reject |
| POST | `/purchase-orders/:id/send` | A, PM | Email supplier |
| PATCH | `/purchase-orders/:id/confirm-date` | SUP | Confirm delivery date |
| PATCH | `/purchase-orders/:id/cancel` | A, PM | Cancel |
| PATCH | `/purchase-orders/:id/close` | A, PM | Close |
| POST | `/purchase-orders/:id/rating` | A, PM | Rate supplier |

### GRN and Transfers

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/grns` | WM, WS | Receive goods |
| GET | `/grns`, `/grns/:id` | A, PM, WM, WS | List, details |
| PATCH | `/grns/:id/review` | WM | Review problem |
| POST | `/grns/:id/putaway` | WM, WS | Confirm bins |
| GET | `/grns/:id/putaway-suggestions` | WM, WS | Suggested bins with capacity, free space and split allocation |
| POST | `/transfers` | WM, WS | Request |
| GET | `/transfers`, `/transfers/:id` | A, WM, WS | List, details |
| PATCH | `/transfers/:id/approve` | A, WM | Approve |
| PATCH | `/transfers/:id/reject` | A, WM | Reject |
| PATCH | `/transfers/:id/cancel` | A, WM, WS | Cancel |
| PATCH | `/transfers/:id/dispatch` | WM, WS | Send |
| PATCH | `/transfers/:id/receive` | WM, WS | Receive |

### Customers and Sales Orders

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/customers` | A, SO | Create and invite |
| GET | `/customers` | A, SO | List |
| GET, PATCH | `/customers/:id` | A, SO | View, update |
| POST | `/sales-orders` | A, SO, CUS | Create |
| GET | `/sales-orders`, `/sales-orders/:id` | A, SO, WM, WS, CUS | List, details |
| PATCH | `/sales-orders/:id` | A, SO | Edit pending order |
| PATCH | `/sales-orders/:id/confirm` | A, SO | Reserve stock |
| PATCH | `/sales-orders/:id/cancel` | A, SO, CUS | Cancel |
| GET | `/sales-orders/:id/picking-list` | WM, WS | Picking list |
| POST | `/sales-orders/:id/pick-scan` | WS | Scan item |
| PATCH | `/sales-orders/:id/pack` | WS | Pack |
| POST | `/sales-orders/:id/dispatch` | A, WM | Dispatch, assign driver |

### Shipments, Invoices and Payments

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/shipments`, `/shipments/:id` | A, WM, SO, DR, CUS | List, status history |
| GET | `/shipments/:id/challan` | A, WM, WS, SO, DR, CUS | Challan PDF (after dispatch) |
| PATCH | `/shipments/:id/status` | DR | In transit, out for delivery, failed |
| POST | `/shipments/:id/proof` | DR | Upload proof, mark delivered |
| PATCH | `/shipments/:id/reschedule` | A, WM | Dispatch again |
| POST | `/shipments/:id/return` | WM | Check and restock |
| GET | `/invoices`, `/invoices/:id` | A, SO, CUS | List, details |
| GET | `/invoices/:id/pdf` | A, SO, CUS | Download |
| POST | `/invoices/:id/payments` | A, SO, CUS | Record payment or start Stripe Checkout (customers: Stripe only) |
| POST | `/invoices/:id/payments/:paymentId/refund` | A, SO | Refund a Stripe payment |
| GET | `/invoices/:id/payments` | A, SO, CUS | Payment history |

### Payments (`/api/v1/payments`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/` | A, SO | List payments |
| GET | `/:id` | A, SO, CUS | Payment details |
| POST | `/:id/refund` | A, SO | Refund a Stripe payment |
| GET | `/stripe/config` | All | Public Stripe settings |
| POST | `/stripe/webhook` | Stripe signature | Settle payments |

### AI (`/api/v1/ai`)

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/status` | All | Whether an AI model is configured |
| GET | `/restock-agent/suggestions` | A, PM | Calculated restock suggestions |
| POST | `/restock-agent/run` | A, PM | Run the agent |
| GET | `/restock-agent/runs`, `/restock-agent/runs/:id` | A, PM | Run history and steps |
| POST | `/anomalies/scan` | A, WM | Scan for anomalies |
| GET | `/anomalies`, `/anomalies/:id` | A, WM | List, details |
| PATCH | `/anomalies/:id/review` | A, WM | Confirm or mark false alarm |
| POST | `/copilot/chat` | A, PM, WM, WS, SO | Ask a question |
| GET | `/copilot/conversations`, `/copilot/conversations/:id` | A, PM, WM, WS, SO | Own conversations |

### Notifications, Reports and Analytics

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/notifications` | All | List |
| PATCH | `/notifications/read-all` | All | Mark all read |
| PATCH | `/notifications/:id/read` | All | Mark read |
| GET | `/dashboard` | All | Role-based summary |
| GET | `/reports/stock`, `/reports/movements` | A, WM | Stock reports |
| GET | `/reports/dead-stock`, `/reports/expiry` | A, WM | Dead and expiring stock |
| GET | `/reports/purchases`, `/reports/suppliers` | A, PM | Purchase reports |
| GET | `/reports/sales` | A | Sales report |
| GET | `/reports/:type/export` | Same as report | `format=xlsx` or `pdf` |
| GET | `/forecasts` | A, PM | Order suggestions |
| GET | `/dashboard/tasks` | All | What to do next |
| GET | `/warehouses/:id/floor` | A, WM, WS | Bins, fullness and contents |
| POST | `/shipments/:id/location` | D | Share position during a delivery |
| GET | `/audit` | A | Activity log |
| GET | `/ai/usage` | A | AI tokens and estimated cost |

### List Query Parameters

All list endpoints accept `page`, `limit`, `sortBy`, `sortOrder` and `searchTerm`.

| Endpoint | Filters |
|---|---|
| `/users` | `role`, `status`, `warehouseId` |
| `/products` | `categoryId`, `isActive` |
| `/inventory` | `warehouseId`, `productId`, `locationId`, `batchId` |
| `/inventory/movements` | `warehouseId`, `productId`, `type`, `from`, `to` |
| `/purchase-orders` | `status`, `supplierId`, `warehouseId`, `from`, `to` |
| `/grns` | `purchaseOrderId`, `warehouseId` |
| `/transfers` | `status`, `sourceId`, `destinationId` |
| `/sales-orders` | `status`, `customerId`, `warehouseId`, `from`, `to` |
| `/shipments` | `status`, `driverId` |
| `/invoices` | `status`, `customerId` |
| `/notifications` | `isRead`, `type` |

## 28. Real-Time Events

Socket.IO rooms: `warehouse:{id}`, `order:{id}`, `user:{id}`. Access is checked before joining.

| Event | Room | Trigger |
|---|---|---|
| `stock:updated` | warehouse | Stock or reservation changes |
| `shipment:status` | order | Shipment status changes |
| `notification:new` | user | New alert or approval |
| `payment:updated` | user, order | Payment or refund changes |

## 29. Validation, Errors and Security

- Validate all input, quantities (greater than zero), dates and status transitions.
- Errors: `400` invalid input, `401` unauthenticated, `403` forbidden, `404` missing, `409` duplicate, insufficient stock or wrong status.
- Hash passwords, validate tokens, check ownership and warehouse scope.
- Validate uploaded file type and size.
- Rate limit login, password and AI endpoints.
- Verify the signature of every Stripe webhook.
- Keep Stripe and AI keys on the server only.

## 30. End-to-End Role Flows

### Admin

```text
Login → Set Company Info → Create Warehouses and Locations
  → Create Categories and Units → Create Users and Assign Roles
  → Monitor Dashboard → Approve → Review Reports
```

### Purchase Manager

```text
Login → Check Low-Stock Alerts and Forecast → Compare Suppliers
  → Create PO → Another Approver Approves → Send to Supplier
  → Track Delivery and GRN → Close PO → Rate Supplier
```

### Warehouse Manager

```text
Login → Check Alerts → Review GRN Problems → Approve Transfers
  → Approve Dispatch and Assign Driver → Handle Failed Deliveries
  → Count Stock → Adjust with Reason → Review Reports
```

### Warehouse Staff

```text
Login → Open PO → Count Items → Submit GRN → Putaway
  → Open Picking List → Scan and Pick → Pack
  → Send or Receive Transfers
```

### Sales Officer

```text
Login → Select or Create Customer → Create Order → Check Available Stock
  → Confirm (Reserve) → Follow Shipment → Record Payment
```

### Driver

```text
Login → View Deliveries → In Transit → Out for Delivery
  → Upload Signature/Photo → Delivered
  (or Failed with reason)
```

### Supplier

```text
Accept Invitation → Set Password → Login → View PO
  → Confirm Delivery Date → Deliver Goods → Check PO Status
```

### Customer

```text
Accept Invitation → Set Password → Login → Browse Products
  → Place Order → Await Confirmation → Track Shipment
  → Receive Goods → View Invoice
```

## 31. Core Business Example

Product: rice (sack), Dhaka warehouse, reorder level 30.

| Step | On hand | Reserved | Available |
|---|---|---|---|
| Start | 40 | 0 | 40 |
| PO for 100: 95 accepted, 3 damaged, 2 short | 135 | 0 | 135 |
| Order A for 80 confirmed | 135 | 80 | 55 |
| Order B for 60 | 135 | 80 | 55 (refused) |
| Transfer of 30 to Khulna approved | 135 | 110 | 25 (low-stock alert) |
| Order A dispatched | 55 | 30 | 25 |
| Transfer dispatched (30 in transit) | 25 | 0 | 25 |

Forecast: 120 sacks over the next 30 days, with a supplier lead time of 7 days (28 more sacks). With safety stock 30, available 25 and incoming 0, the suggested order is **153 sacks**.

## 32. Final Project Objective

StockFlow should provide a reliable platform where:

- Every item's location and quantity is known in real time.
- Purchasing is approved and traceable.
- Stock cannot be sold twice.
- Deliveries are tracked and proven.
- Reports and suggestions help decide what to buy.

The implementation must prioritise **business-rule correctness, data integrity, role-based authorization, transactional safety and a complete stock audit trail**.

## 33. Out of Scope (First Version)

Turn-by-turn navigation, multiple companies, split shipments, returns after successful delivery, full accounting and native mobile apps.

## 34. AI Features

The AI works inside the API through any OpenAI-compatible model. It reads only data the signed-in user may see and never approves, sends or changes stock. Numbers come from the system's own calculations, not from the model.

### Restock Agent (Admin, Purchase Manager)

- Suggests what to reorder and compares suppliers on price, lead time, fill rate, damage, punctuality and rating.
- Runs manually or on a schedule and may create `DRAFT` purchase orders. Another user must approve them.
- Every run keeps its status, summary and steps.
- Without a model, calculated suggestions still work and no drafts are created.
- Steps appear live. If the model fails after creating drafts, those drafts are kept and approvers are notified.

### Stock Anomaly Detection (Admin, Warehouse Manager)

- Uses statistics, so it works without a model. Runs manually or on a schedule.
- Looks for unusual adjustments, after-hours activity, supplier quality problems, transfer losses and sales spikes.
- Each finding shows severity, value at stake and reasons. It is reviewed as `CONFIRMED` or `FALSE_ALARM`.
- A reviewed finding returns only if the loss at least doubles. Repeated false alarms make the next flag about the same subject harder to trigger.
- Nobody reviews a finding about their own activity.
- High-severity findings send a notification. A finding does not accuse any person.

### Ops Copilot (all internal roles except Driver)

- Answers questions about operations in English or Bangla and shows what it looked up.
- Answers are streamed and come with the records, charts and order suggestions behind them.
- It is read-only, saves each user's conversations and hides cost data from roles not allowed to see it.
- Without a model, it reports that it is unavailable.

## 35. Proposal Review (25 December 2026)

Found by comparing the 12 proposal features with the backend and frontend code. Backend work is complete; the frontend lives in the separate `warehouse-frontend` repository.

| # | Item | Feature | Backend | Frontend | Section |
|---|---|---|---|---|---|
| 1 | Suggest a putaway bin | 5. GRN and Putaway | [x] | [ ] | 12 |
| 2 | Delivery challan PDF | 8. Pick-Pack-Dispatch | [x] | [ ] | 16 |
| 3 | Charts on report screens | 11. Reports and Analytics | [x] | [ ] | 20 |
| 4 | Used and free space per bin | 2. Location Mapping | [x] | [ ] | 7 |