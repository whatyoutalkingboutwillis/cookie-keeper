/**
 * Names and hostnames that are documented, public, and checkable — no model, no
 * guessing. Every entry exists so the dashboard can say WHY something is flagged
 * and name the family, instead of calling a cookie "bad" and expecting trust.
 *
 * Kept deliberately small and categorised. Consent and session cookies are in
 * here too, because a list that only knows how to accuse is not an audit.
 */

export const FAMILIES = {
  analytics: {
    label: "Analytics",
    note: "counts visits and behaviour",
    names: [
      /^_ga($|_)/, /^_gid$/, /^_gat/, /^_gac_/, /^__utm[a-z]$/, /^__utmt/,
      /^_hj/, /^mp_/, /^ajs_/, /^amplitude_/, /^_pk_/, /^pk_/, /^_clck$/, /^_clsk$/,
      /^_ce\./, /^optimizelyEndUserId$/, /^vuid$/, /^_vwo_/, /^km_/, /^__kla_id$/,
      /^_iub_cs/, /^_parsely/, /^_pinterest_/, /^atuvc$/, /^atuvs$/,
    ],
  },
  advertising: {
    label: "Advertising",
    note: "builds a profile to target ads",
    names: [
      /^_fbp$/, /^_fbc$/, /^_gcl_/, /^IDE$/, /^DSID$/, /^ANID$/, /^NID$/, /^__gads$/, /^__gpi$/,
      /^MUID$/, /^MR$/, /^SRM_B$/, /^_uetsid$/, /^_uetvid$/, /^_uetmsclkid$/,
      /^lidc$/, /^bcookie$/, /^bscookie$/, /^UserMatchHistory$/, /^_ttp$/, /^ttclid$/,
      /^personalization_id$/, /^guest_id/, /^_scid$/, /^sc_at$/, /^_pin_unauth$/,
      /^tuuid/, /^uuid2$/, /^anj$/, /^icu$/, /^t_gid$/, /^TapAd_/, /^um$/, /^umeh$/,
    ],
  },
  consent: {
    label: "Consent record",
    note: "remembers the choice you made in a cookie banner — harmless, and usually keep it",
    names: [/^CONSENT$/, /^SOCS$/, /^euconsent-v2$/, /^OptanonConsent$/, /^OptanonAlertBoxClosed$/,
            /^CookieConsent$/, /^cookieyes-/, /^cky-/, /^borlabs-cookie/, /^moove_gdpr/, /^eucookie/],
  },
  session: {
    label: "Session",
    note: "keeps you logged in or carries a form — deleting it signs you out",
    names: [/^PHPSESSID$/, /^JSESSIONID$/, /^ASP\.NET_SessionId$/, /^laravel_session$/, /^ci_session$/,
            /^connect\.sid$/, /^csrftoken$/, /^XSRF-TOKEN$/, /^wordpress_/, /^wp-settings-/, /^wp_woocommerce/,
            /^_shopify_/, /^_secure_session_id$/, /^SID$/, /^HSID$/, /^SSID$/, /^APISID$/, /^SAPISID$/,
            /^__Secure-/, /^__Host-/, /^sessionid$/, /^sid$/, /^auth$/, /^token$/],
  },
};

/** Domains whose whole business is measuring or targeting people. */
export const TRACKER_DOMAINS = [
  "doubleclick.net", "google-analytics.com", "googletagmanager.com", "googlesyndication.com",
  "googleadservices.com", "analytics.google.com", "facebook.com", "facebook.net", "fbcdn.net",
  "criteo.com", "criteo.net", "scorecardresearch.com", "quantserve.com", "adnxs.com",
  "rubiconproject.com", "pubmatic.com", "openx.net", "casalemedia.com", "smartadserver.com",
  "taboola.com", "outbrain.com", "hotjar.com", "mixpanel.com", "segment.io", "segment.com",
  "amplitude.com", "fullstory.com", "mouseflow.com", "clarity.ms", "bing.com", "linkedin.com",
  "tiktok.com", "twitter.com", "x.com", "pinterest.com", "snapchat.com", "reddit.com",
  "matomo.cloud", "statcounter.com", "yandex.ru", "vk.com", "hubspot.com", "marketo.net",
  "pardot.com", "salesforce.com", "demdex.net", "omtrdc.net", "2o7.net", "adobedtm.com",
];
