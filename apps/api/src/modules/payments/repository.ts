import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { TenantScope } from '../../plugins/auth.js';

type Db = PrismaClient | Prisma.TransactionClient;

// A verified Stripe event names a connected account, and that account is what names the business,
// as the slug does on the storefront. Reads nothing but what finding it needs.
export function findBusinessByAccount(db: Db, stripeAccountId: string) {
  return db.tenant.findUnique({
    where: { stripeAccountId },
    select: { id: true, slug: true },
  });
}

// A business's link to Stripe. The tenant comes only from the scope given at construction.
export class ConnectionRepository {
  constructor(
    private readonly db: Db,
    private readonly scope: TenantScope,
  ) {}

  find() {
    return this.db.tenant.findUniqueOrThrow({
      where: { id: this.scope.tenantId },
      select: { slug: true, contactEmail: true, stripeAccountId: true, chargesEnabled: true },
    });
  }

  // True only if this call stored it: an account, once stored, is never replaced.
  async setAccount(stripeAccountId: string): Promise<boolean> {
    const { count } = await this.db.tenant.updateMany({
      where: { id: this.scope.tenantId, stripeAccountId: null },
      data: { stripeAccountId },
    });
    return count === 1;
  }

  // True only if this call changed it.
  async setCharges(chargesEnabled: boolean): Promise<boolean> {
    const { count } = await this.db.tenant.updateMany({
      where: { id: this.scope.tenantId, chargesEnabled: !chargesEnabled },
      data: { chargesEnabled },
    });
    return count === 1;
  }
}

export type NewPayment = Pick<
  Prisma.PaymentUncheckedCreateInput,
  'bookingId' | 'stripeAccountId' | 'amountCents' | 'currency' | 'feeCents' | 'expiresAt'
>;

type PaymentStatus = Prisma.PaymentGetPayload<object>['status'];

// What a move may set besides the status. Never the tenant, the booking or the amount.
interface Moved {
  paymentIntentId?: string;
  refundId?: string;
  refundFailure?: string | null;
}

// A booking's payment. The tenant comes only from the scope given at construction.
export class PaymentRepository {
  constructor(
    private readonly db: Db,
    private readonly scope: TenantScope,
  ) {}

  private own(id: string) {
    return { id, tenantId: this.scope.tenantId };
  }

  find(id: string) {
    return this.db.payment.findUnique({ where: this.own(id) });
  }

  findByBooking(bookingId: string) {
    const tenantId_bookingId = { tenantId: this.scope.tenantId, bookingId };
    return this.db.payment.findUnique({ where: { tenantId_bookingId } });
  }

  // With the booking it pays for, as the visitor coming back from Stripe is told about it.
  findBySession(checkoutSessionId: string) {
    return this.db.payment.findFirst({
      where: { tenantId: this.scope.tenantId, checkoutSessionId },
      include: { booking: { select: { status: true, reference: true } } },
    });
  }

  findByRefund(refundId: string) {
    return this.db.payment.findFirst({ where: { tenantId: this.scope.tenantId, refundId } });
  }

  // How many times this was done to the payment, as the audit log tells it.
  countAudited(id: string, action: string) {
    return this.db.auditLog.count({
      where: { tenantId: this.scope.tenantId, entityType: 'Payment', entityId: id, action },
    });
  }

  // Fields are picked one by one, so that nothing handed in can set the tenant or the status.
  create({ bookingId, stripeAccountId, amountCents, currency, feeCents, expiresAt }: NewPayment) {
    const tenantId = this.scope.tenantId;
    return this.db.payment.create({
      data: { tenantId, bookingId, stripeAccountId, amountCents, currency, feeCents, expiresAt },
    });
  }

  // True only if this call stored it: a payment keeps the first session it was given.
  async setSession(id: string, checkoutSessionId: string, checkoutUrl: string): Promise<boolean> {
    const { count } = await this.db.payment.updateMany({
      where: { ...this.own(id), checkoutSessionId: null },
      data: { checkoutSessionId, checkoutUrl },
    });
    return count === 1;
  }

  // True only for the caller whose write took the payment out of the status it was read in.
  async move(id: string, from: PaymentStatus, to: PaymentStatus, moved: Moved = {}) {
    const { paymentIntentId, refundId, refundFailure } = moved;
    const { count } = await this.db.payment.updateMany({
      where: { ...this.own(id), status: from },
      data: { status: to, paymentIntentId, refundId, refundFailure },
    });
    return count === 1;
  }
}

// Holds whose time is up, of every business. Only the sweep uses it: nothing serving a request may.
export function findHoldsPast(db: PrismaClient, before: Date, take: number) {
  return db.payment.findMany({
    where: { status: 'OPEN', expiresAt: { lt: before } },
    orderBy: { expiresAt: 'asc' },
    take,
  });
}
