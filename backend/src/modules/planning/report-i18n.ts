export type ReportLocale = 'en' | 'ta' | 'hi';

export function normalizeReportLocale(raw?: string): ReportLocale {
  if (raw === 'ta' || raw === 'hi') return raw;
  return 'en';
}

export interface ReportStrings {
  pdfMeta: {
    organization: string;
    factoryPortfolio: string;
    preparedFor: string;
    reportingPeriod: string;
    generated: string;
    totalRecords: string;
    confidentialFooter: string;
    pageOf: (page: number, total: number) => string;
  };
  titles: {
    md: string;
    factoryManager: string;
    jobs: string;
    supervisor: string;
    operator: string;
    qcInspector: string;
    storeDispatch: string;
    packingStaff: string;
    roleDefault: string;
  };
  subtitles: {
    md: string;
    factoryManager: string;
    jobs: string;
    supervisor: string;
    operator: string;
    qcInspector: string;
    storeDispatch: string;
    packingStaff: string;
  };
  sheets: {
    jobs: string;
    supervisor: string;
    operator: string;
    qcInspector: string;
    storeDispatch: string;
    packingStaff: string;
    defaultSheet: string;
  };
  sections: {
    detailedJobLedger: string;
    showingJobs: (count: number) => string;
    emptyJobs: string;
  };
  kpis: {
    totalJobs: string;
    activeJobs: string;
    orderQuantity: string;
    cuttingOutput: string;
    qcInspected: string;
    qcReleased: string;
    reworkQty: string;
    rejectedQty: string;
    packedQty: string;
    dispatchedQty: string;
    onSchedule: string;
    draftLabel: (count: number) => string;
    pastTargetLabel: (count: number) => string;
  };
  headers: {
    jobCode: string;
    factory: string;
    status: string;
    orderQty: string;
    cuttingQty: string;
    packedQty: string;
    dispatchedQty: string;
    targetDate: string;
    bundleCode: string;
    size: string;
    color: string;
    qty: string;
    inspected: string;
    passed: string;
    rework: string;
    rejected: string;
    released: string;
    stage: string;
    completedAt: string;
    carrier: string;
    vehicle: string;
    destination: string;
    cartons: string;
    quantity: string;
    cartonCode: string;
    gatePass: string;
  };
}

const REPORT_STRINGS: Record<ReportLocale, ReportStrings> = {
  en: {
    pdfMeta: {
      organization: 'ORGANIZATION',
      factoryPortfolio: 'FACTORY / PORTFOLIO',
      preparedFor: 'PREPARED FOR',
      reportingPeriod: 'REPORTING PERIOD',
      generated: 'GENERATED',
      totalRecords: 'TOTAL RECORDS',
      confidentialFooter: 'CONFIDENTIAL — STITCHFLOW ENTERPRISE REPORT',
      pageOf: (p, t) => `Page ${p} of ${t}`,
    },
    titles: {
      md: 'Executive Production Performance Report',
      factoryManager: 'Factory Operations Performance Report',
      jobs: 'Production Jobs & Stage Execution Report',
      supervisor: 'StitchFlow — Supervisor Line Bundles & WIP',
      operator: 'StitchFlow — Operator Stage Completion Log',
      qcInspector: 'StitchFlow — QC Inspection & Release Ledger',
      storeDispatch: 'StitchFlow — Dispatch & Gate Pass Manifests',
      packingStaff: 'StitchFlow — Packing Cartons & Dispatch Status',
      roleDefault: 'StitchFlow — Role Production Export',
    },
    subtitles: {
      md: 'Authorized Portfolio Overview • Execution, Quality & Dispatch Intelligence',
      factoryManager: 'Factory-Level Operations • Cutting, QC & Shipment Readiness',
      jobs: 'Scoped Job Order Execution & Stage Throughput Ledger',
      supervisor: 'Active Line Bundles, Stage Progress & Quality Balances',
      operator: 'Verified Stage Completions & Output Audit Trail',
      qcInspector: 'Inspection Counts, Rework Balance & Packing Release Ledger',
      storeDispatch: 'Approved Shipment Manifests, Vehicles & Gate Pass Compliance',
      packingStaff: 'Sealed Cartons, Warehouse Receipt & Dispatch Status',
    },
    sheets: {
      jobs: 'Jobs Report',
      supervisor: 'Line Bundles WIP',
      operator: 'Operator Output',
      qcInspector: 'QC Ledger',
      storeDispatch: 'Dispatch Manifests',
      packingStaff: 'Packing Cartons',
      defaultSheet: 'StitchFlow Export',
    },
    sections: {
      detailedJobLedger: 'Detailed Job Execution Ledger',
      showingJobs: (count) => `Showing ${count} authorized production job(s) in current scope`,
      emptyJobs: 'No production jobs matched the selected factory or target date range.',
    },
    kpis: {
      totalJobs: 'Total Jobs',
      activeJobs: 'Active Jobs',
      orderQuantity: 'Order Quantity',
      cuttingOutput: 'Cutting Output',
      qcInspected: 'QC Inspected',
      qcReleased: 'QC Released',
      reworkQty: 'Rework Qty',
      rejectedQty: 'Rejected Qty',
      packedQty: 'Packed Qty',
      dispatchedQty: 'Dispatched Qty',
      onSchedule: 'On schedule',
      draftLabel: (c) => `${c} draft`,
      pastTargetLabel: (c) => `${c} past target`,
    },
    headers: {
      jobCode: 'Job Code',
      factory: 'Factory',
      status: 'Status',
      orderQty: 'Order Qty',
      cuttingQty: 'Cutting Qty',
      packedQty: 'Packed Qty',
      dispatchedQty: 'Dispatched Qty',
      targetDate: 'Target Date',
      bundleCode: 'Bundle Code',
      size: 'Size',
      color: 'Color',
      qty: 'Qty',
      inspected: 'Inspected',
      passed: 'Passed',
      rework: 'Rework',
      rejected: 'Rejected',
      released: 'Released',
      stage: 'Stage',
      completedAt: 'Completed At',
      carrier: 'Carrier',
      vehicle: 'Vehicle',
      destination: 'Destination',
      cartons: 'Cartons',
      quantity: 'Quantity',
      cartonCode: 'Carton Code',
      gatePass: 'Gate Pass',
    },
  },
  ta: {
    pdfMeta: {
      organization: 'நிறுவனம்',
      factoryPortfolio: 'தொழிற்சாலை / தொகுப்பு',
      preparedFor: 'தயாரிக்கப்பட்டது',
      reportingPeriod: 'அறிக்கை காலம்',
      generated: 'உருவாக்கப்பட்டது',
      totalRecords: 'மொத்த பதிவுகள்',
      confidentialFooter: 'ரகசியம் — STITCHFLOW நிறுவன அறிக்கை',
      pageOf: (p, t) => `பக்கம் ${p} / ${t}`,
    },
    titles: {
      md: 'நிர்வாக உற்பத்தி செயல்திறன் அறிக்கை',
      factoryManager: 'தொழிற்சாலை செயல்பாட்டு செயல்திறன் அறிக்கை',
      jobs: 'உற்பத்தி வேலைகள் & நிலை செயல்பாட்டு அறிக்கை',
      supervisor: 'StitchFlow — மேற்பார்வையாளர் வரிசை கட்டுகள் & WIP',
      operator: 'StitchFlow — ஆபரேட்டர் நிலை நிறைவுப் பதிவு',
      qcInspector: 'StitchFlow — QC ஆய்வு & விடுவிப்புப் பதிவேடு',
      storeDispatch: 'StitchFlow — அனுப்புதல் & கேட் பாஸ் பட்டியல்கள்',
      packingStaff: 'StitchFlow — பேக்கிங் பெட்டிகள் & அனுப்புதல் நிலை',
      roleDefault: 'StitchFlow — பங்கு உற்பத்தி ஏற்றுமதி',
    },
    subtitles: {
      md: 'அங்கீகரிக்கப்பட்ட தொகுப்பு பார்வை • உற்பத்தி, தரம் & அனுப்புதல்',
      factoryManager: 'தொழிற்சாலை செயல்பாடுகள் • வெட்டுதல், QC & அனுப்புதல்',
      jobs: 'வேலை ஆணை செயல்பாடு & நிலை வெளியீட்டுப் பதிவேடு',
      supervisor: 'செயலில் உள்ள கட்டுகள், நிலை முன்னேற்றம் & தர இருப்பு',
      operator: 'சரிபார்க்கப்பட்ட நிலை நிறைவுகள் & வெளியீட்டுப் பதிவு',
      qcInspector: 'ஆய்வு எண்ணிக்கை, மறுவேலை இருப்பு & பேக்கிங் விடுவிப்பு',
      storeDispatch: 'ஏற்கப்பட்ட சரக்கு பட்டியல்கள், வாகனங்கள் & கேட் பாஸ்',
      packingStaff: 'சீல் செய்யப்பட்ட பெட்டிகள், கிடங்கு & அனுப்புதல் நிலை',
    },
    sheets: {
      jobs: 'வேலைகள் அறிக்கை',
      supervisor: 'வரிசை கட்டுகள் WIP',
      operator: 'ஆபரேட்டர் வெளியீடு',
      qcInspector: 'QC பதிவேடு',
      storeDispatch: 'அனுப்புதல் பட்டியல்கள்',
      packingStaff: 'பேக்கிங் பெட்டிகள்',
      defaultSheet: 'StitchFlow ஏற்றுமதி',
    },
    sections: {
      detailedJobLedger: 'விரிவான வேலை செயல்பாட்டுப் பதிவேடு',
      showingJobs: (count) => `தற்போதைய வரம்பில் ${count} அங்கீகரிக்கப்பட்ட உற்பத்தி வேலை(கள்)`,
      emptyJobs: 'தேர்ந்தெடுக்கப்பட்ட தொழிற்சாலை அல்லது தேதி வரம்பில் வேலைகள் இல்லை.',
    },
    kpis: {
      totalJobs: 'மொத்த வேலைகள்',
      activeJobs: 'செயலில் உள்ள வேலைகள்',
      orderQuantity: 'ஆர்டர் அளவு',
      cuttingOutput: 'வெட்டுதல் வெளியீடு',
      qcInspected: 'QC ஆய்வு',
      qcReleased: 'QC விடுவிப்பு',
      reworkQty: 'மறுவேலை அளவு',
      rejectedQty: 'நிராகரிப்பு அளவு',
      packedQty: 'பேக்கிங் அளவு',
      dispatchedQty: 'அனுப்பிய அளவு',
      onSchedule: 'அட்டவணைப்படி',
      draftLabel: (c) => `${c} வரைவு`,
      pastTargetLabel: (c) => `${c} இலக்கு கடந்தது`,
    },
    headers: {
      jobCode: 'வேலை குறியீடு',
      factory: 'தொழிற்சாலை',
      status: 'நிலை',
      orderQty: 'ஆர்டர் அளவு',
      cuttingQty: 'வெட்டுதல் அளவு',
      packedQty: 'பேக்கிங் அளவு',
      dispatchedQty: 'அனுப்பிய அளவு',
      targetDate: 'இலக்கு தேதி',
      bundleCode: 'கட்டு குறியீடு',
      size: 'அளவு',
      color: 'நிறம்',
      qty: 'எண்ணிக்கை',
      inspected: 'ஆய்வு',
      passed: 'தேர்ச்சி',
      rework: 'மறுவேலை',
      rejected: 'நிராகரிப்பு',
      released: 'விடுவிப்பு',
      stage: 'நிலை',
      completedAt: 'முடிந்த நேரம்',
      carrier: 'சரக்கு வாகனம்',
      vehicle: 'வாகன எண்',
      destination: 'சேருமிடம்',
      cartons: 'பெட்டிகள்',
      quantity: 'அளவு',
      cartonCode: 'பெட்டி குறியீடு',
      gatePass: 'கேட் பாஸ்',
    },
  },
  hi: {
    pdfMeta: {
      organization: 'संगठन',
      factoryPortfolio: 'फ़ैक्टरी / पोर्टफोलियो',
      preparedFor: 'तैयार किया गया',
      reportingPeriod: 'रिपोर्टिंग अवधि',
      generated: 'निर्मित',
      totalRecords: 'कुल रिकॉर्ड',
      confidentialFooter: 'गोपनीय — STITCHFLOW एंटरप्राइज़ रिपोर्ट',
      pageOf: (p, t) => `पृष्ठ ${p} / ${t}`,
    },
    titles: {
      md: 'कार्यकारी उत्पादन प्रदर्शन रिपोर्ट',
      factoryManager: 'फ़ैक्टरी संचालन प्रदर्शन रिपोर्ट',
      jobs: 'उत्पादन कार्य और चरण निष्पादन रिपोर्ट',
      supervisor: 'StitchFlow — सुपरवाइज़र लाइन बंडल और WIP',
      operator: 'StitchFlow — ऑपरेटर चरण पूर्णता लॉग',
      qcInspector: 'StitchFlow — QC निरीक्षण और रिलीज़ लेज़र',
      storeDispatch: 'StitchFlow — डिस्पैच और गेट पास मैनिफेस्ट',
      packingStaff: 'StitchFlow — पैकिंग कार्टन और डिस्पैच स्थिति',
      roleDefault: 'StitchFlow — भूमिका उत्पादन निर्यात',
    },
    subtitles: {
      md: 'अधिकृत पोर्टफोलियो अवलोकन • निष्पादन, गुणवत्ता और डिस्पैच',
      factoryManager: 'फ़ैक्टरी स्तर संचालन • कटिंग, QC और शिपमेंट तैयारी',
      jobs: 'कार्य आदेश निष्पादन और चरण थ्रूपुट लेज़र',
      supervisor: 'सक्रिय लाइन बंडल, चरण प्रगति और गुणवत्ता शेष',
      operator: 'सत्यापित चरण पूर्णता और आउटपुट ऑडिट ट्रेल',
      qcInspector: 'निरीक्षण संख्या, रीवर्क शेष और पैकिंग रिलीज़',
      storeDispatch: 'स्वीकृत शिपमेंट मैनिफेस्ट, वाहन और गेट पास अनुपालन',
      packingStaff: 'सील किए गए कार्टन, गोदाम रसीद और डिस्पैच स्थिति',
    },
    sheets: {
      jobs: 'जॉब्स रिपोर्ट',
      supervisor: 'लाइन बंडल WIP',
      operator: 'ऑपरेटर आउटपुट',
      qcInspector: 'QC लेज़र',
      storeDispatch: 'डिस्पैच मैनिफेस्ट',
      packingStaff: 'पैकिंग कार्टन',
      defaultSheet: 'StitchFlow निर्यात',
    },
    sections: {
      detailedJobLedger: 'विस्तृत कार्य निष्पादन लेज़र',
      showingJobs: (count) => `वर्तमान दायरे में ${count} अधिकृत उत्पादन कार्य`,
      emptyJobs: 'चयनित फ़ैक्टरी या तिथि सीमा में कोई उत्पादन कार्य नहीं मिला।',
    },
    kpis: {
      totalJobs: 'कुल कार्य',
      activeJobs: 'सक्रिय कार्य',
      orderQuantity: 'ऑर्डर मात्रा',
      cuttingOutput: 'कटिंग आउटपुट',
      qcInspected: 'QC निरीक्षित',
      qcReleased: 'QC रिलीज़',
      reworkQty: 'रीवर्क मात्रा',
      rejectedQty: 'अस्वीकृत मात्रा',
      packedQty: 'पैक मात्रा',
      dispatchedQty: 'डिस्पैच मात्रा',
      onSchedule: 'समय पर',
      draftLabel: (c) => `${c} ड्राफ्ट`,
      pastTargetLabel: (c) => `${c} लक्ष्य से पीछे`,
    },
    headers: {
      jobCode: 'जॉब कोड',
      factory: 'फ़ैक्टरी',
      status: 'स्थिति',
      orderQty: 'ऑर्डर मात्रा',
      cuttingQty: 'कटिंग मात्रा',
      packedQty: 'पैक मात्रा',
      dispatchedQty: 'डिस्पैच मात्रा',
      targetDate: 'लक्ष्य तिथि',
      bundleCode: 'बंडल कोड',
      size: 'आकार',
      color: 'रंग',
      qty: 'मात्रा',
      inspected: 'निरीक्षित',
      passed: 'उत्तीर्ण',
      rework: 'रीवर्क',
      rejected: 'अस्वीकृत',
      released: 'रिलीज़',
      stage: 'चरण',
      completedAt: 'पूर्ण समय',
      carrier: 'वाहक',
      vehicle: 'वाहन',
      destination: 'गंतव्य',
      cartons: 'कार्टन',
      quantity: 'मात्रा',
      cartonCode: 'कार्टन कोड',
      gatePass: 'गेट पास',
    },
  },
};

export function getReportStrings(locale?: string): ReportStrings {
  return REPORT_STRINGS[normalizeReportLocale(locale)];
}
