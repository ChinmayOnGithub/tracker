import { apiSuccess, apiError } from '@/lib/api-response'
import { AuthService } from '@/lib/services/AuthService'
import { EntitlementService } from '@/lib/services/EntitlementService'
import { BillingService } from '@/lib/services/BillingService'
import { getAllPlans, getIntroductoryOfferId } from '@/lib/billing/plans'
import { BILLING_CAPABILITIES, getCapabilityValue } from '@/lib/billing/capabilities'
import { getBillingProvider } from '@/lib/billing/providers'
import { isRazorpayConfigured } from '@/lib/env'
import type { ProviderSubscription } from '@/lib/billing/types'

async function fetchLiveProviderContract(
  providerSubscriptionId: string
): Promise<ProviderSubscription | null> {
  if (!isRazorpayConfigured()) return null
  try {
    const provider = getBillingProvider()
    return await Promise.race([
      provider.retrieveSubscription(providerSubscriptionId),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
    ])
  } catch (err) {
    console.warn('[MobileBilling] Live provider contract fetch skipped:', err)
    return null
  }
}

export async function GET(request: Request) {
  try {
    const user = await AuthService.resolveAuthFromRequest(request)
    if (!user) {
      return apiError('UNAUTHENTICATED', 'Missing or invalid session token', 401)
    }

    // Safe server-side auto-reconciliation for transitional checkout state (mirrors web)
    try {
      const currentSub = await BillingService.getSubscription(user.id)
      if (currentSub && (currentSub.status === 'PENDING' || currentSub.status === 'CREATED')) {
        await BillingService.reconcileSubscriptionState(user.id, currentSub.providerSubscriptionId)
      }
    } catch (reconcileErr) {
      console.warn('[MobileBilling] Safe auto-reconciliation skipped:', reconcileErr)
    }

    const [entitlements, sub, customerRow, eligibleForIntro, historyRows] = await Promise.all([
      EntitlementService.getEntitlements(user.id),
      BillingService.getSubscription(user.id).catch((err) => {
        console.warn('[MobileBilling] Subscription fetch fallback:', err)
        return null
      }),
      BillingService.getBillingCustomer(user.id).catch(() => null),
      BillingService.isEligibleForIntroductoryOffer(user.id).catch(() => false),
      BillingService.getBillingHistory(user.id, 50).catch((err) => {
        console.warn('[MobileBilling] Billing history fetch fallback:', err)
        return []
      }),
    ])

    const liveContract = sub?.providerSubscriptionId
      ? await fetchLiveProviderContract(sub.providerSubscriptionId)
      : null

    const canonicalState =
      entitlements.subscription?.canonicalState ?? (entitlements.isPro ? 'ACTIVE' : 'FREE')

    const customer = customerRow
      ? {
          provider: customerRow.provider,
          providerCustomerId: customerRow.providerCustomerId,
          currency: customerRow.currency,
          hasUsedIntroductoryOffer: customerRow.hasUsedIntroductoryOffer,
          introductoryOfferClaimedAt: customerRow.introductoryOfferClaimedAt
            ? customerRow.introductoryOfferClaimedAt.toISOString()
            : null,
        }
      : null

    const subscription = sub
      ? {
          id: sub.id,
          provider: sub.provider,
          providerSubscriptionId: sub.providerSubscriptionId,
          providerCustomerId: liveContract?.customerId ?? customerRow?.providerCustomerId ?? null,
          status: liveContract?.status ? liveContract.status.toUpperCase() : sub.status,
          canonicalState,
          planId: sub.plan,
          billingInterval: sub.billingInterval,
          currentPeriodStart: (liveContract?.currentStart ?? sub.currentPeriodStart)?.toISOString() ?? null,
          currentPeriodEnd: (liveContract?.currentEnd ?? sub.currentPeriodEnd)?.toISOString() ?? null,
          nextChargeAt: liveContract?.chargeAt ? liveContract.chargeAt.toISOString() : null,
          contractStartAt: liveContract?.startAt ? liveContract.startAt.toISOString() : null,
          contractEndAt: liveContract?.endAt ? liveContract.endAt.toISOString() : null,
          paidCount: liveContract?.paidCount ?? null,
          remainingCount: liveContract?.remainingCount ?? null,
          totalCount: liveContract?.totalCount ?? null,
          paymentMethod: liveContract?.paymentMethod ?? null,
          shortUrl: liveContract?.shortUrl ?? null,
          trialStart: sub.trialStart ? sub.trialStart.toISOString() : null,
          trialEnd: sub.trialEnd ? sub.trialEnd.toISOString() : null,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd || Boolean(liveContract?.cancelAtPeriodEnd),
          canceledAt: sub.canceledAt ? sub.canceledAt.toISOString() : null,
          isIntroductory: sub.isIntroductory,
          createdAt: sub.createdAt.toISOString(),
          updatedAt: sub.updatedAt.toISOString(),
        }
      : null

    const capabilities = BILLING_CAPABILITIES.map((definition) => ({
      key: definition.key,
      name: definition.name,
      description: definition.description,
      moduleLabel: definition.moduleLabel,
      enabled: getCapabilityValue(entitlements, definition.key),
    }))

    const plans = getAllPlans().map((p) => ({
      id: p.id,
      tier: p.tier,
      name: p.name,
      tagline: p.tagline,
      price: p.price,
      introductoryPrice: p.introductoryPrice ?? null,
      currency: p.currency,
      interval: p.interval,
      popular: Boolean(p.popular),
    }))

    const history = historyRows.map((tx) => ({
      id: tx.id,
      provider: tx.provider,
      amount: tx.amount,
      currency: tx.currency,
      status: tx.status,
      method: tx.method ?? null,
      paidAt: tx.paidAt ? tx.paidAt.toISOString() : null,
      createdAt: tx.createdAt.toISOString(),
      providerPaymentId: tx.providerPaymentId,
      providerSubscriptionId: tx.subscription?.providerSubscriptionId ?? null,
      plan: tx.subscription?.plan ?? null,
      billingInterval: tx.subscription?.billingInterval ?? null,
    }))

    return apiSuccess({
      isPro: entitlements.isPro,
      tier: entitlements.tier,
      plan: entitlements.plan,
      canonicalState,
      isEligibleForIntro: eligibleForIntro && Boolean(getIntroductoryOfferId()),
      paymentsConfigured: isRazorpayConfigured(),
      features: entitlements.features,
      limits: entitlements.limits,
      customer,
      subscription,
      capabilities,
      plans,
      history,
    })
  } catch (error) {
    console.error('[MobileBilling] Internal error:', error)
    return apiError('INTERNAL_ERROR', 'Failed to retrieve billing entitlements', 500)
  }
}
