-- DropForeignKey
ALTER TABLE "GRN" DROP CONSTRAINT "GRN_reviewedById_fkey";

-- DropForeignKey
ALTER TABLE "GRNItem" DROP CONSTRAINT "GRNItem_batchId_fkey";

-- DropForeignKey
ALTER TABLE "GRNItemPutaway" DROP CONSTRAINT "GRNItemPutaway_grnItemId_fkey";

-- DropForeignKey
ALTER TABLE "GRNItemPutaway" DROP CONSTRAINT "GRNItemPutaway_locationId_fkey";

-- DropForeignKey
ALTER TABLE "GRNItemPutaway" DROP CONSTRAINT "GRNItemPutaway_putawayById_fkey";

-- DropForeignKey
ALTER TABLE "Inventory" DROP CONSTRAINT "Inventory_batchId_fkey";

-- DropForeignKey
ALTER TABLE "InvitationToken" DROP CONSTRAINT "InvitationToken_userId_fkey";

-- DropForeignKey
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_shipmentId_fkey";

-- DropForeignKey
ALTER TABLE "PasswordResetCode" DROP CONSTRAINT "PasswordResetCode_userId_fkey";

-- DropForeignKey
ALTER TABLE "PurchaseOrder" DROP CONSTRAINT "PurchaseOrder_approvedById_fkey";

-- DropForeignKey
ALTER TABLE "RefreshToken" DROP CONSTRAINT "RefreshToken_userId_fkey";

-- DropForeignKey
ALTER TABLE "SalesOrder" DROP CONSTRAINT "SalesOrder_cancelledById_fkey";

-- DropForeignKey
ALTER TABLE "SalesOrder" DROP CONSTRAINT "SalesOrder_confirmedById_fkey";

-- DropForeignKey
ALTER TABLE "Shipment" DROP CONSTRAINT "Shipment_driverId_fkey";

-- DropForeignKey
ALTER TABLE "Shipment" DROP CONSTRAINT "Shipment_returnCheckedById_fkey";

-- DropForeignKey
ALTER TABLE "ShipmentReturnItem" DROP CONSTRAINT "ShipmentReturnItem_salesOrderItemId_fkey";

-- DropForeignKey
ALTER TABLE "ShipmentReturnItem" DROP CONSTRAINT "ShipmentReturnItem_shipmentId_fkey";

-- DropForeignKey
ALTER TABLE "ShipmentStatusHistory" DROP CONSTRAINT "ShipmentStatusHistory_changedById_fkey";

-- DropForeignKey
ALTER TABLE "StaffProfile" DROP CONSTRAINT "StaffProfile_userId_fkey";

-- DropForeignKey
ALTER TABLE "StockMovement" DROP CONSTRAINT "StockMovement_batchId_fkey";

-- DropForeignKey
ALTER TABLE "StockReservation" DROP CONSTRAINT "StockReservation_batchId_fkey";

-- DropForeignKey
ALTER TABLE "StockReservation" DROP CONSTRAINT "StockReservation_productId_fkey";

-- DropForeignKey
ALTER TABLE "StockReservation" DROP CONSTRAINT "StockReservation_salesOrderItemId_fkey";

-- DropForeignKey
ALTER TABLE "StockReservation" DROP CONSTRAINT "StockReservation_transferItemId_fkey";

-- DropForeignKey
ALTER TABLE "StockReservation" DROP CONSTRAINT "StockReservation_warehouseId_fkey";

-- DropForeignKey
ALTER TABLE "SupplierRating" DROP CONSTRAINT "SupplierRating_purchaseOrderId_fkey";

-- DropForeignKey
ALTER TABLE "SupplierRating" DROP CONSTRAINT "SupplierRating_ratedById_fkey";

-- DropForeignKey
ALTER TABLE "SupplierRating" DROP CONSTRAINT "SupplierRating_supplierId_fkey";

-- DropForeignKey
ALTER TABLE "Transfer" DROP CONSTRAINT "Transfer_approvedById_fkey";

-- DropForeignKey
ALTER TABLE "Transfer" DROP CONSTRAINT "Transfer_cancelledById_fkey";

-- DropForeignKey
ALTER TABLE "Transfer" DROP CONSTRAINT "Transfer_rejectedById_fkey";

-- DropForeignKey
ALTER TABLE "TransferItem" DROP CONSTRAINT "TransferItem_batchId_fkey";

-- AlterTable
ALTER TABLE "Batch" ALTER COLUMN "batchNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "Category" ALTER COLUMN "name" SET DATA TYPE VARCHAR(150);

-- AlterTable
ALTER TABLE "Company" ALTER COLUMN "name" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "phone" SET DATA TYPE VARCHAR(30),
ALTER COLUMN "email" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "website" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "currency" SET DATA TYPE VARCHAR(10),
ALTER COLUMN "timezone" SET DATA TYPE VARCHAR(64);

-- AlterTable
ALTER TABLE "Customer" ALTER COLUMN "name" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "contactPerson" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "phone" SET DATA TYPE VARCHAR(30);

-- AlterTable
ALTER TABLE "GRN" ALTER COLUMN "grnNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "GRNItem" ADD COLUMN     "locationId" TEXT,
ADD COLUMN     "putawayAt" TIMESTAMPTZ(3),
ADD COLUMN     "putawayById" TEXT,
ALTER COLUMN "batchNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "Invoice" ALTER COLUMN "invoiceNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "Location" ALTER COLUMN "code" SET DATA TYPE VARCHAR(50);

-- AlterTable
ALTER TABLE "Notification" ALTER COLUMN "title" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "Payment" ALTER COLUMN "reference" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "idempotencyKey" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "Product" ALTER COLUMN "sku" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "barcode" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "name" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "PurchaseOrder" DROP COLUMN "supplierConfirmedDate",
ADD COLUMN     "confirmedDeliveryDate" DATE,
ADD COLUMN     "ratedAt" TIMESTAMPTZ(3),
ADD COLUMN     "ratedById" TEXT,
ADD COLUMN     "supplierRating" INTEGER,
ADD COLUMN     "supplierRatingComment" TEXT,
ALTER COLUMN "poNumber" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "expectedDate" SET DATA TYPE DATE,
ALTER COLUMN "totalAmount" SET NOT NULL,
ALTER COLUMN "totalAmount" SET DEFAULT 0;

-- AlterTable
ALTER TABLE "SalesOrder" ALTER COLUMN "orderNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "SalesOrderItem" ADD COLUMN     "returnedDamagedQuantity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "returnedGoodQuantity" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Shipment" ALTER COLUMN "shipmentNumber" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "challanNumber" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "receivedByName" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "ShipmentStatusHistory" ALTER COLUMN "idempotencyKey" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "StockMovement" ALTER COLUMN "referenceType" SET DATA TYPE VARCHAR(50),
ALTER COLUMN "referenceNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "StockReservation" DROP COLUMN "batchId",
DROP COLUMN "productId",
DROP COLUMN "type",
DROP COLUMN "warehouseId";

-- AlterTable
ALTER TABLE "Supplier" ALTER COLUMN "companyName" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "contactPerson" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "phone" SET DATA TYPE VARCHAR(30),
ALTER COLUMN "paymentTerms" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "averageRating" SET DEFAULT 0;

-- AlterTable
ALTER TABLE "Transfer" ALTER COLUMN "transferNumber" SET DATA TYPE VARCHAR(100);

-- AlterTable
ALTER TABLE "Unit" ALTER COLUMN "name" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "abbreviation" SET DATA TYPE VARCHAR(20);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "employeeCode" VARCHAR(50),
ADD COLUMN     "licenceNumber" VARCHAR(100),
ADD COLUMN     "phone" VARCHAR(30),
ADD COLUMN     "vehicleNumber" VARCHAR(50),
ALTER COLUMN "name" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "email" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "Warehouse" ALTER COLUMN "name" SET DATA TYPE VARCHAR(255),
ALTER COLUMN "code" SET DATA TYPE VARCHAR(50),
ALTER COLUMN "city" SET DATA TYPE VARCHAR(100),
ALTER COLUMN "phone" SET DATA TYPE VARCHAR(30);

-- DropTable
DROP TABLE "GRNItemPutaway";

-- DropTable
DROP TABLE "InvitationToken";

-- DropTable
DROP TABLE "PasswordResetCode";

-- DropTable
DROP TABLE "RefreshToken";

-- DropTable
DROP TABLE "ShipmentReturnItem";

-- DropTable
DROP TABLE "StaffProfile";

-- DropTable
DROP TABLE "SupplierRating";

-- DropEnum
DROP TYPE "ReservationType";

-- CreateIndex
CREATE INDEX "Customer_name_idx" ON "Customer"("name");

-- CreateIndex
CREATE INDEX "Customer_isActive_idx" ON "Customer"("isActive");

-- CreateIndex
CREATE INDEX "GRN_status_idx" ON "GRN"("status");

-- CreateIndex
CREATE INDEX "GRNItem_locationId_idx" ON "GRNItem"("locationId");

-- CreateIndex
CREATE INDEX "Location_type_idx" ON "Location"("type");

-- CreateIndex
CREATE INDEX "Product_categoryId_idx" ON "Product"("categoryId");

-- CreateIndex
CREATE INDEX "Product_unitId_idx" ON "Product"("unitId");

-- CreateIndex
CREATE INDEX "Product_isActive_idx" ON "Product"("isActive");

-- CreateIndex
CREATE INDEX "PurchaseOrder_status_idx" ON "PurchaseOrder"("status");

-- CreateIndex
CREATE INDEX "SalesOrder_status_idx" ON "SalesOrder"("status");

-- CreateIndex
CREATE INDEX "Supplier_companyName_idx" ON "Supplier"("companyName");

-- CreateIndex
CREATE INDEX "Supplier_isActive_idx" ON "Supplier"("isActive");

-- CreateIndex
CREATE INDEX "TransferItem_productId_idx" ON "TransferItem"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "User_employeeCode_key" ON "User"("employeeCode");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");

-- CreateIndex
CREATE INDEX "User_status_idx" ON "User"("status");

-- CreateIndex
CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");

-- CreateIndex
CREATE INDEX "Warehouse_isActive_idx" ON "Warehouse"("isActive");

-- AddForeignKey
ALTER TABLE "GRN" ADD CONSTRAINT "GRN_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GRNItem" ADD CONSTRAINT "GRNItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GRNItem" ADD CONSTRAINT "GRNItem_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GRNItem" ADD CONSTRAINT "GRNItem_putawayById_fkey" FOREIGN KEY ("putawayById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "Shipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_ratedById_fkey" FOREIGN KEY ("ratedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_returnCheckedById_fkey" FOREIGN KEY ("returnCheckedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentStatusHistory" ADD CONSTRAINT "ShipmentStatusHistory_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_salesOrderItemId_fkey" FOREIGN KEY ("salesOrderItemId") REFERENCES "SalesOrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_transferItemId_fkey" FOREIGN KEY ("transferItemId") REFERENCES "TransferItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransferItem" ADD CONSTRAINT "TransferItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
