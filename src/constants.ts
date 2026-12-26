import type { CardData } from './types';

export const METADATA_KEY = 'caregiver_card_data';
export const STORAGE_CUSTOM_TAGS = 'caregiver_custom_tags_v1';
export const STORAGE_AVAILABLE_TAGS_V2 = 'caregiver_available_tags_v2';
export const STORAGE_AVAILABLE_TAGS = 'caregiver_available_tags_v3';

export const DAYS_LIST = [
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
  '星期日',
];

export const DAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
export const JS_DAY_TO_CHINESE = ['日', '一', '二', '三', '四', '五', '六'];

export const LEGACY_REMOVED_DEFAULT_TAGS = [
  '可陪同外出',
  '可洗澡',
  '熟悉失智照顧',
  '有汽機車',
];

export const DEFAULT_TAGS = [
  '男生',
  '女生',
  '可移位',
  '會備餐',
  '會管灌',
  '可夜間服務',
  '有身障',
  '有失智',
  '有單一級',
];

export const TAICHUNG_DISTRICTS = [
  '太平區', '大里區', '霧峰區', '東區', '南區', '西區', '北區', '中區',
  '北屯區', '西屯區', '南屯區', '烏日區', '豐原區', '潭子區', '大雅區',
  '神岡區', '后里區', '沙鹿區', '清水區', '梧棲區', '大甲區', '龍井區',
  '大肚區', '新社區', '東勢區', '石岡區', '外埔區', '大安區', '和平區',
];

export const TIME_OPTIONS: string[] = (() => {
  const arr: string[] = [];
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 5) {
      arr.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return arr;
})();

export const CSV_HEADERS = [
  '姓名',
  '單位名稱',
  '聯絡電話',
  '特質標籤',
  '排程類型',
  '星期或特定日期',
  '我前面沒有接案',
  '結束時間',
  '結束行政區',
  '結束路段',
  '我後面沒有接案',
  '後續開始時間',
  '後續行政區',
  '後續路段',
  '可接案區域',
];

export const SAMPLE_CARD_DATA: CardData = {
  v: 2,
  name: '王大寶',
  org: '',
  phone: '',
  tags: ['男生', '可移位', '會備餐'],
  slots: [
    {
      scheduleType: 'weekly',
      days: ['星期一', '星期三', '星期五'],
      dates: [],
      noPrev: false,
      endTime: '12:00',
      endDist: '太平區',
      endRoad: '中山路',
      noNext: false,
      nextTime: '14:20',
      nextDist: '大里區',
      nextRoad: '成功路',
      areas: ['霧峰區', '太平區'],
    },
    {
      scheduleType: 'weekly',
      days: ['星期一'],
      dates: [],
      noPrev: false,
      endTime: '15:25',
      endDist: '大里區',
      endRoad: '成功路',
      noNext: true,
      nextTime: '',
      nextDist: '',
      nextRoad: '',
      areas: ['太平區', '霧峰區'],
    },
  ],
};
