// src/config/crawlerConfig.js
//
// Cấu hình Crawler cho YBOX
// study_level values must match scholarships.study_levels API: bachelor/master/doctoral/other.
// Mỗi nguồn = 1 object

const REGION = {
  ASIA: { continent: "Châu Á", country: null },
};

const COMMON_YBOX_CONFIG = {
  sourceName: "YBOX",
  baseUrl: "https://ybox.vn",
  maxItems: 100,
  pagination: {
    type: "infinite-scroll",
    maxBatches: 40,
    maxIdleRounds: 2,
    waitTimeoutMs: 10000,
    requestDelayMs: 1500,
    triggerSelector: "#tmp-check",
    totalSelector: ".col-md-9 h6.panel-title a.text-primary",
  },
  steps: [
    {
      type: "waitForSelector",
      selector: "#tmp-check",
      label: "Đợi danh sách bài viết tải xong",
      waitAfter: 1000,
    },
  ],
  selectors: {
    // Cào ở trang danh sách
    item: ".col-md-9 .post--article:not(.loading-articles)",
    title: "h2.post-title a",
    link: "h2.post-title a",
    deadline: ".due-date span",
    // Cào ở trang chi tiết
    detailContent: "#post-content",
  },
};

const crawlConfigs = [
  {
    key: "uit-forum",
    sourceName: "UIT Forum",
    adapter: "uit-forum",
    enabled: true,
    sourceUrl: "https://forum.uit.edu.vn/c/ho-tro-doi-song/hoc-bong-giai-thuong-giao-luu/31",
    baseUrl: "https://forum.uit.edu.vn",
    // Eligibility, destination and levels are extracted during review, not inferred from the host.
    defaults: { study_levels: ["unknown"] },
    maxItems: 100,
    maxPages: 8,
    requestDelayMs: 1000,
  },
  {
    ...COMMON_YBOX_CONFIG,
    key: "ybox-all",
    label: "YBOX toàn cầu",
    enabled: true,
    sourceUrl: "https://ybox.vn/hoc-bong-du-hoc-tk-c2",
    // All regions and levels; AI/Admin determine actual eligibility from the article.
    defaults: { study_levels: ["unknown"] },
    maxItems: 200,
  },
  {
    ...COMMON_YBOX_CONFIG,
    key: "ybox-bachelor",
    label: "YBOX cử nhân — Châu Á",
    enabled: true,
    sourceUrl:
      "https://ybox.vn/hoc-bong-du-hoc-tai-chau-a-singapore-nhat-ban-han-quoc-cu-nhan-tk-c2t3g1",
    defaults: { ...REGION.ASIA, study_level: "bachelor" },
  },
  {
    ...COMMON_YBOX_CONFIG,
    key: "ybox-master",
    label: "YBOX thạc sĩ — Châu Á",
    enabled: true,
    sourceUrl:
      "https://ybox.vn/hoc-bong-du-hoc-tai-chau-a-singapore-nhat-ban-han-quoc-thac-si-tk-c2t3g2",
    defaults: { ...REGION.ASIA, study_level: "master" },
  },
  {
    ...COMMON_YBOX_CONFIG,
    key: "ybox-phd",
    label: "YBOX tiến sĩ — Châu Á",
    enabled: true,
    sourceUrl:
      "https://ybox.vn/hoc-bong-du-hoc-tai-chau-a-singapore-nhat-ban-han-quoc-tien-si-nghien-cuu-sinh-tk-c2t3g3",
    defaults: { ...REGION.ASIA, study_level: "doctoral" },
  },
  {
    ...COMMON_YBOX_CONFIG,
    key: "ybox-exchange",
    label: "YBOX trao đổi ngắn hạn — Châu Á",
    enabled: true,
    sourceUrl:
      "https://ybox.vn/hoc-bong-du-hoc-tai-chau-a-singapore-nhat-ban-han-quoc-trao-doi-ngan-han-and-giao-luu-van-hoa-tk-c2t3g5",
    defaults: { ...REGION.ASIA, study_level: "other" },
  },
];

module.exports = crawlConfigs;
