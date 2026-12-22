// 账户服务可在「设置 → 账户」中配置官方或自建服务器，因此账户功能始终可用。
const hasApiBaseUrl = (import.meta.env.LR_API_BASE_URL ?? "").trim() !== "";

export namespace FeatureFlags {
  /**
   * 用户登录、注册以及所有和云服务有关的功能
   */
  export const USER = true;
  /**
   * AI扩展节点等所有和AI有关的功能
   */
  export const AI = hasApiBaseUrl;
  export const TELEMETRY = hasApiBaseUrl;
}
