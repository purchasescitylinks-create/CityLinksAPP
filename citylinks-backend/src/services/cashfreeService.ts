import { Cashfree, CFEnvironment } from 'cashfree-pg';
import { prisma } from '../lib/prisma';

export interface CashfreeSettings {
  appId: string;
  secretKey: string;
  environment: 'SANDBOX' | 'PRODUCTION';
}

/**
 * Retrieves Cashfree config: prefers dynamic Postgres SystemSetting set by Super Admin,
 * falling back to process.env.
 */
export async function getCashfreeConfig(): Promise<CashfreeSettings> {
  try {
    const row: any = await prisma.$queryRawUnsafe(
      `SELECT "value" FROM "SystemSetting" WHERE "key" = 'CASHFREE_GATEWAY_CONFIG' LIMIT 1;`
    );
    if (row && row.length > 0 && row[0].value) {
      const parsed = JSON.parse(row[0].value);
      if (parsed.appId && parsed.secretKey) {
        return {
          appId: parsed.appId.trim(),
          secretKey: parsed.secretKey.trim(),
          environment: (parsed.environment || 'SANDBOX').toUpperCase() === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX',
        };
      }
    }
  } catch (err) {
    console.warn('[Cashfree] Could not read gateway config from SystemSetting:', err);
  }

  return {
    appId: process.env.CASHFREE_APP_ID || '',
    secretKey: process.env.CASHFREE_SECRET_KEY || '',
    environment: (process.env.CASHFREE_ENV || 'SANDBOX').toUpperCase() === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX',
  };
}

export async function getCashfreeClient(): Promise<{ client: Cashfree; appId: string; secretKey: string }> {
  const config = await getCashfreeConfig();
  const env = config.environment === 'PRODUCTION' ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX;
  const client = new Cashfree(env, config.appId, config.secretKey);
  return { client, appId: config.appId, secretKey: config.secretKey };
}

export interface CreateOrderParams {
  orderId: string;
  orderAmount: number;
  orderCurrency?: string;
  customerPhone: string;
  customerEmail?: string;
  customerName?: string;
  customerId: string;
  returnUrl: string;
}

/**
 * Creates a Cashfree payment session for an order
 */
export async function createCashfreePaymentOrder(params: CreateOrderParams) {
  const { client, appId, secretKey } = await getCashfreeClient();
  if (!appId || !secretKey) {
    throw new Error('Cashfree Gateway credentials not configured. Please configure in Super Admin Hub.');
  }

  const request = {
    order_id: params.orderId,
    order_amount: params.orderAmount,
    order_currency: params.orderCurrency || 'INR',
    customer_details: {
      customer_id: params.customerId,
      customer_name: params.customerName || 'CityLinks Customer',
      customer_email: params.customerEmail || 'support@citylinks.in',
      customer_phone: params.customerPhone.replace(/[^0-9]/g, '').slice(-10) || '9999999999',
    },
    order_meta: {
      return_url: params.returnUrl,
      payment_methods: 'cc,dc,upi,nb',
    },
  };

  try {
    const response = await client.PGCreateOrder(request as any);
    return response.data;
  } catch (error: any) {
    console.error('[Cashfree] Order creation error:', error?.response?.data || error.message);
    throw new Error(error?.response?.data?.message || 'Cashfree payment order creation failed');
  }
}

/**
 * Fetches order status directly from Cashfree PG
 */
export async function getCashfreeOrderStatus(orderId: string) {
  const { client } = await getCashfreeClient();
  try {
    const response = await client.PGFetchOrder(orderId);
    return response.data;
  } catch (error: any) {
    console.error('[Cashfree] Status check error:', error?.response?.data || error.message);
    throw new Error(error?.response?.data?.message || 'Failed to verify Cashfree order');
  }
}
