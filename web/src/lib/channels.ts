import type { ChannelPlatform } from "@/lib/api";

/** What each sales-channel platform is called, how its stores are addressed, and its keys. */
export const PLATFORMS: Record<
  ChannelPlatform,
  {
    name: string;
    addressLabel: string;
    addressPlaceholder: string;
    addressHint: string;
    keys: { name: string; label: string; secret: boolean }[];
    notify: string;
    tint: string; // tile background and icon color
  }
> = {
  shopify: {
    name: "Shopify",
    addressLabel: "Store address",
    addressPlaceholder: "your-store.myshopify.com",
    addressHint: "The myshopify.com address, shown in Shopify under Settings › Domains",
    keys: [
      { name: "client_id", label: "Client ID", secret: false },
      { name: "client_secret", label: "Client secret", secret: true },
    ],
    notify: "Let Shopify email buyers their tracking number",
    tint: "bg-[#e3f1df] text-[#3d7a2c]",
  },
  woocommerce: {
    name: "WooCommerce",
    addressLabel: "Store address",
    addressPlaceholder: "https://shop.example.com",
    addressHint: "Your store's web address, including any folder WordPress is installed in",
    keys: [
      { name: "consumer_key", label: "Consumer key", secret: false },
      { name: "consumer_secret", label: "Consumer secret", secret: true },
    ],
    notify: "Send buyers the tracking number as a WooCommerce customer note",
    tint: "bg-[#efe8f7] text-[#7f54b3]",
  },
  magento: {
    name: "Magento",
    addressLabel: "Store address",
    addressPlaceholder: "https://store.example.com",
    addressHint: "The address of your Magento storefront",
    keys: [{ name: "access_token", label: "Integration access token", secret: true }],
    notify: "Let Magento email buyers the shipment and tracking number",
    tint: "bg-[#fdeee6] text-[#c4541c]",
  },
};

export const platformName = (p: string | undefined) => (p && p in PLATFORMS ? PLATFORMS[p as ChannelPlatform].name : "the store");
