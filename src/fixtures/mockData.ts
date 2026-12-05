// Centralized mock data for StitchFlow demo
import {
  Factory,
  User,
  Buyer,
  Style,
  Line,
  Job,
  Bundle,
  QCInspection,
  StockItem,
  Carton,
  Alert,
  ReworkTask,
  ShiftSummary,
} from '../core/types';

// ─── Organization ─────────────────────────────────────────────────────────────
export const ORGANIZATION = {
  name: 'StitchFlow Manufacturing',
  code: 'SFM',
  totalFactories: 2,
};

// ─── Factories ─────────────────────────────────────────────────────────────────
export const FACTORIES: Factory[] = [
  {
    id: 'factory-a',
    name: 'Factory A',
    code: 'FA',
    location: 'Chennai, Tamil Nadu',
    totalLines: 8,
    activeLines: 6,
    capacity: 2400,
  },
  {
    id: 'factory-b',
    name: 'Factory B',
    code: 'FB',
    location: 'Coimbatore, Tamil Nadu',
    totalLines: 6,
    activeLines: 4,
    capacity: 1800,
  },
];

// ─── Buyers ───────────────────────────────────────────────────────────────────
export const BUYERS: Buyer[] = [
  { id: 'buyer-1', name: 'Nordic Apparel AB', code: 'NAB', country: 'Sweden' },
  { id: 'buyer-2', name: 'Marks & Spencer', code: 'MNS', country: 'UK' },
  { id: 'buyer-3', name: 'Zara International', code: 'ZI', country: 'Spain' },
  { id: 'buyer-4', name: 'H&M Group', code: 'HM', country: 'Sweden' },
];

// ─── Styles ────────────────────────────────────────────────────────────────────
export const STYLES: Style[] = [
  {
    id: 'style-1',
    name: 'Polo T-Shirt',
    code: 'PTS-001',
    buyerId: 'buyer-1',
    category: 'Tops',
    description: 'Classic polo collar t-shirt, 100% cotton piqué',
    sizes: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    colors: ['Navy', 'White', 'Red', 'Forest Green'],
    samValue: 14.5,
  },
  {
    id: 'style-2',
    name: 'Chino Trousers',
    code: 'CT-002',
    buyerId: 'buyer-2',
    category: 'Bottoms',
    description: 'Slim fit chino trousers, 98% cotton 2% elastane',
    sizes: ['28', '30', '32', '34', '36', '38'],
    colors: ['Khaki', 'Olive', 'Navy', 'Stone'],
    samValue: 22.3,
  },
  {
    id: 'style-3',
    name: 'Linen Shirt',
    code: 'LS-003',
    buyerId: 'buyer-3',
    category: 'Tops',
    description: 'Relaxed linen shirt, 100% linen',
    sizes: ['S', 'M', 'L', 'XL'],
    colors: ['Ecru', 'Blue', 'Pink'],
    samValue: 18.7,
  },
];

// ─── Lines ─────────────────────────────────────────────────────────────────────
export const LINES: Line[] = [
  {
    id: 'line-1',
    factoryId: 'factory-a',
    name: 'Line 1',
    code: 'FA-L1',
    capacity: 300,
    supervisorId: 'user-sup-1',
    stages: ['Cutting', 'Sewing', 'Kaja', 'Ironing', 'QC', 'Packing'],
  },
  {
    id: 'line-2',
    factoryId: 'factory-a',
    name: 'Line 2',
    code: 'FA-L2',
    capacity: 300,
    supervisorId: 'user-sup-2',
    stages: ['Cutting', 'Sewing', 'Kaja', 'Ironing', 'QC', 'Packing'],
  },
  {
    id: 'line-3',
    factoryId: 'factory-a',
    name: 'Line 3',
    code: 'FA-L3',
    capacity: 300,
    supervisorId: 'user-sup-1',
    stages: ['Cutting', 'Sewing', 'Kaja', 'Ironing', 'QC', 'Packing'],
  },
  {
    id: 'line-4',
    factoryId: 'factory-b',
    name: 'Line 1',
    code: 'FB-L1',
    capacity: 450,
    supervisorId: 'user-sup-3',
    stages: ['Cutting', 'Sewing', 'Kaja', 'Ironing', 'QC', 'Packing'],
  },
];

// ─── Users (Demo) ──────────────────────────────────────────────────────────────
export const DEMO_USERS: User[] = [
  {
    id: 'user-md-1',
    employeeId: 'EMP-0001',
    name: 'Aravind Krishnamurthy',
    role: 'md',
    factoryId: 'factory-a',
    factoryName: 'StitchFlow HQ',
    avatarInitials: 'AK',
    shiftType: 'morning',
  },
  {
    id: 'user-fm-1',
    employeeId: 'EMP-0010',
    name: 'Priya Subramaniam',
    role: 'factory-manager',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    avatarInitials: 'PS',
    shiftType: 'morning',
  },
  {
    id: 'user-sup-1',
    employeeId: 'EMP-0021',
    name: 'Rajan Muthukumar',
    role: 'supervisor',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    lineId: 'line-1',
    lineName: 'Line 1',
    avatarInitials: 'RM',
    shiftType: 'morning',
  },
  {
    id: 'user-op-1',
    employeeId: 'EMP-0045',
    name: 'Kavitha Devi',
    role: 'operator',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    lineId: 'line-1',
    lineName: 'Line 1',
    avatarInitials: 'KD',
    shiftType: 'morning',
  },
  {
    id: 'user-qc-1',
    employeeId: 'EMP-0062',
    name: 'Senthil Kumar',
    role: 'qc-inspector',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    avatarInitials: 'SK',
    shiftType: 'morning',
  },
  {
    id: 'user-store-1',
    employeeId: 'EMP-0071',
    name: 'Murugan Pandian',
    role: 'store-dispatch',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    avatarInitials: 'MP',
    shiftType: 'morning',
  },
  {
    id: 'user-pack-1',
    employeeId: 'EMP-0083',
    name: 'Lakshmi Narayanan',
    role: 'packing-staff',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    lineId: 'line-1',
    lineName: 'Line 1',
    avatarInitials: 'LN',
    shiftType: 'morning',
  },
];

// ─── Jobs ──────────────────────────────────────────────────────────────────────
export const JOBS: Job[] = [
  {
    id: 'job-1001',
    jobCode: 'JOB-1001',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    buyerId: 'buyer-1',
    buyerName: 'Nordic Apparel AB',
    styleId: 'style-1',
    styleName: 'Polo T-Shirt',
    orderQuantity: 1200,
    status: 'active',
    startDate: '2026-11-01',
    targetDate: '2026-11-30',
    lineId: 'line-1',
    lineName: 'Line 1',
    colors: ['Navy', 'White'],
    sizes: ['S', 'M', 'L', 'XL'],
    cuttingQty: 1200,
    sewingOutQty: 980,
    packingQty: 760,
    reworkQty: 15,
    rejectedQty: 5,
    pendingQcQty: 220,
    efficiency: 82,
    samValue: 14.5,
  },
  {
    id: 'job-1002',
    jobCode: 'JOB-1002',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    buyerId: 'buyer-2',
    buyerName: 'Marks & Spencer',
    styleId: 'style-2',
    styleName: 'Chino Trousers',
    orderQuantity: 800,
    status: 'active',
    startDate: '2026-11-05',
    targetDate: '2026-12-05',
    lineId: 'line-2',
    lineName: 'Line 2',
    colors: ['Khaki', 'Olive'],
    sizes: ['30', '32', '34', '36'],
    cuttingQty: 800,
    sewingOutQty: 540,
    packingQty: 380,
    reworkQty: 22,
    rejectedQty: 8,
    pendingQcQty: 160,
    efficiency: 76,
    samValue: 22.3,
  },
  {
    id: 'job-1003',
    jobCode: 'JOB-1003',
    factoryId: 'factory-b',
    factoryName: 'Factory B',
    buyerId: 'buyer-3',
    buyerName: 'Zara International',
    styleId: 'style-3',
    styleName: 'Linen Shirt',
    orderQuantity: 600,
    status: 'on-hold',
    startDate: '2026-11-10',
    targetDate: '2026-12-10',
    lineId: 'line-4',
    lineName: 'Line 1',
    colors: ['Ecru', 'Blue'],
    sizes: ['S', 'M', 'L'],
    cuttingQty: 420,
    sewingOutQty: 280,
    packingQty: 180,
    reworkQty: 10,
    rejectedQty: 3,
    pendingQcQty: 100,
    efficiency: 68,
    samValue: 18.7,
  },
  {
    id: 'job-1004',
    jobCode: 'JOB-1004',
    factoryId: 'factory-a',
    factoryName: 'Factory A',
    buyerId: 'buyer-4',
    buyerName: 'H&M Group',
    styleId: 'style-1',
    styleName: 'Polo T-Shirt',
    orderQuantity: 2000,
    status: 'active',
    startDate: '2026-11-15',
    targetDate: '2026-12-20',
    lineId: 'line-3',
    lineName: 'Line 3',
    colors: ['Red', 'Forest Green'],
    sizes: ['XS', 'S', 'M', 'L', 'XL', 'XXL'],
    cuttingQty: 1200,
    sewingOutQty: 800,
    packingQty: 500,
    reworkQty: 30,
    rejectedQty: 12,
    pendingQcQty: 300,
    efficiency: 71,
    samValue: 14.5,
  },
];

// ─── Bundles ───────────────────────────────────────────────────────────────────
export const BUNDLES: Bundle[] = [
  {
    id: 'bundle-521',
    bundleCode: 'BND-00521',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    size: 'L',
    color: 'Navy',
    quantity: 24,
    status: 'qc-pending',
    lineId: 'line-1',
    lineName: 'Line 1',
    cuttingDate: '2026-11-02',
    currentStage: 'QC',
    operatorId: 'user-op-1',
    operatorName: 'Kavitha Devi',
    completedQty: 24,
    reworkQty: 0,
    rejectedQty: 0,
  },
  {
    id: 'bundle-522',
    bundleCode: 'BND-00522',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    size: 'M',
    color: 'Navy',
    quantity: 24,
    status: 'sewing',
    lineId: 'line-1',
    lineName: 'Line 1',
    cuttingDate: '2026-11-02',
    currentStage: 'Sewing',
    operatorId: 'user-op-1',
    operatorName: 'Kavitha Devi',
    completedQty: 18,
    reworkQty: 0,
    rejectedQty: 0,
  },
  {
    id: 'bundle-523',
    bundleCode: 'BND-00523',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    size: 'L',
    color: 'White',
    quantity: 24,
    status: 'packing',
    lineId: 'line-1',
    lineName: 'Line 1',
    cuttingDate: '2026-11-01',
    currentStage: 'Packing',
    completedQty: 24,
    reworkQty: 2,
    rejectedQty: 0,
  },
  {
    id: 'bundle-524',
    bundleCode: 'BND-00524',
    jobId: 'job-1002',
    jobCode: 'JOB-1002',
    styleName: 'Chino Trousers',
    size: '32',
    color: 'Khaki',
    quantity: 20,
    status: 'rework',
    lineId: 'line-2',
    lineName: 'Line 2',
    cuttingDate: '2026-11-06',
    currentStage: 'Rework',
    completedQty: 20,
    reworkQty: 5,
    rejectedQty: 1,
  },
  {
    id: 'bundle-525',
    bundleCode: 'BND-00525',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    size: 'XL',
    color: 'Navy',
    quantity: 24,
    status: 'packed',
    lineId: 'line-1',
    lineName: 'Line 1',
    cuttingDate: '2026-11-01',
    currentStage: 'Packed',
    completedQty: 24,
    reworkQty: 0,
    rejectedQty: 0,
  },
];

// ─── QC Inspections ────────────────────────────────────────────────────────────
export const QC_INSPECTIONS: QCInspection[] = [
  {
    id: 'qc-001',
    bundleId: 'bundle-521',
    bundleCode: 'BND-00521',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    inspectorId: 'user-qc-1',
    inspectorName: 'Senthil Kumar',
    status: 'pending',
    inspectedQty: 0,
    passedQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    releasedQty: 0,
    defects: [],
    inspectionDate: '2026-11-23',
    notes: 'Awaiting inline QC check',
  },
  {
    id: 'qc-002',
    bundleId: 'bundle-523',
    bundleCode: 'BND-00523',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    inspectorId: 'user-qc-1',
    inspectorName: 'Senthil Kumar',
    status: 'passed',
    inspectedQty: 200,
    passedQty: 180,
    reworkQty: 15,
    rejectedQty: 5,
    releasedQty: 180,
    defects: [
      {
        id: 'def-1',
        code: 'D001',
        description: 'Stitch skip',
        count: 8,
        severity: 'major',
        location: 'Collar join',
      },
      {
        id: 'def-2',
        code: 'D002',
        description: 'Colour variation',
        count: 7,
        severity: 'minor',
        location: 'Front panel',
      },
    ],
    inspectionDate: '2026-11-22',
    notes: 'Main inspection complete. 15 pcs sent for rework.',
  },
];

// ─── Rework Tasks ──────────────────────────────────────────────────────────────
export const REWORK_TASKS: ReworkTask[] = [
  {
    id: 'rw-001',
    bundleCode: 'BND-00523',
    jobCode: 'JOB-1001',
    defectDescription: 'Stitch skip at collar join',
    quantity: 8,
    assignedTo: 'Kavitha Devi',
    status: 'in-progress',
    dueDate: '2026-11-24',
    createdAt: '2026-11-22',
  },
  {
    id: 'rw-002',
    bundleCode: 'BND-00523',
    jobCode: 'JOB-1001',
    defectDescription: 'Colour variation - front panel',
    quantity: 7,
    assignedTo: 'Kavitha Devi',
    status: 'pending',
    dueDate: '2026-11-24',
    createdAt: '2026-11-22',
  },
  {
    id: 'rw-003',
    bundleCode: 'BND-00524',
    jobCode: 'JOB-1002',
    defectDescription: 'Button hole misalignment',
    quantity: 5,
    status: 'pending',
    dueDate: '2026-11-25',
    createdAt: '2026-11-21',
  },
];

// ─── Stock Items ───────────────────────────────────────────────────────────────
export const STOCK_ITEMS: StockItem[] = [
  {
    id: 'stk-001',
    name: 'Cotton Piqué Fabric',
    code: 'FAB-CPQ-NVY',
    category: 'Fabric',
    unit: 'meters',
    currentStock: 2400,
    minimumStock: 500,
    locationId: 'loc-1',
    locationName: 'Rack A-1',
  },
  {
    id: 'stk-002',
    name: 'Polo Buttons - Navy',
    code: 'BTN-PL-NVY',
    category: 'Trimmings',
    unit: 'pieces',
    currentStock: 8500,
    minimumStock: 2000,
    locationId: 'loc-2',
    locationName: 'Rack B-3',
  },
  {
    id: 'stk-003',
    name: 'Chino Fabric - Khaki',
    code: 'FAB-CHN-KHK',
    category: 'Fabric',
    unit: 'meters',
    currentStock: 320,
    minimumStock: 500,
    locationId: 'loc-3',
    locationName: 'Rack A-4',
  },
  {
    id: 'stk-004',
    name: 'Packing Carton (Medium)',
    code: 'PKG-CTN-MED',
    category: 'Packing',
    unit: 'pieces',
    currentStock: 450,
    minimumStock: 100,
    locationId: 'loc-4',
    locationName: 'Packing Store',
  },
];

// ─── Cartons ───────────────────────────────────────────────────────────────────
export const CARTONS: Carton[] = [
  {
    id: 'ctn-001',
    cartonCode: 'CTN-10045',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    color: 'Navy',
    size: 'L',
    quantity: 24,
    status: 'sealed',
    createdAt: '2026-11-20',
    packedBy: 'Lakshmi Narayanan',
  },
  {
    id: 'ctn-002',
    cartonCode: 'CTN-10046',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    color: 'Navy',
    size: 'XL',
    quantity: 24,
    status: 'sealed',
    createdAt: '2026-11-20',
    packedBy: 'Lakshmi Narayanan',
  },
  {
    id: 'ctn-003',
    cartonCode: 'CTN-10047',
    jobId: 'job-1001',
    jobCode: 'JOB-1001',
    styleName: 'Polo T-Shirt',
    color: 'White',
    size: 'M',
    quantity: 24,
    status: 'open',
    createdAt: '2026-11-23',
    packedBy: 'Lakshmi Narayanan',
  },
];

// ─── Alerts ────────────────────────────────────────────────────────────────────
export const ALERTS: Alert[] = [
  {
    id: 'alert-001',
    type: 'bottleneck',
    severity: 'high',
    title: 'Bottleneck: Ironing Stage',
    message: 'JOB-1001 ironing stage has 240 pcs queued. Expected delay: 3 hrs.',
    factoryId: 'factory-a',
    jobId: 'job-1001',
    timestamp: '2026-11-23T09:30:00',
    isRead: false,
  },
  {
    id: 'alert-002',
    type: 'stock',
    severity: 'critical',
    title: 'Low Stock: Chino Fabric Khaki',
    message: 'Current stock 320m. Minimum 500m. JOB-1002 may halt in 2 days.',
    factoryId: 'factory-a',
    timestamp: '2026-11-23T08:00:00',
    isRead: false,
  },
  {
    id: 'alert-003',
    type: 'quality',
    severity: 'medium',
    title: 'High Rework Rate: JOB-1002',
    message: 'Rework rate 4.1% (22 pcs). Target: <2%. Chino trousers button holes.',
    factoryId: 'factory-a',
    jobId: 'job-1002',
    timestamp: '2026-11-23T07:15:00',
    isRead: true,
  },
  {
    id: 'alert-004',
    type: 'delay',
    severity: 'high',
    title: 'On-Hold: JOB-1003 Linen Shirt',
    message: 'Fabric shortage from supplier. ETA unknown. Shipment deadline at risk.',
    factoryId: 'factory-b',
    jobId: 'job-1003',
    timestamp: '2026-11-22T16:00:00',
    isRead: false,
  },
];

// ─── Shift Summary ──────────────────────────────────────────────────────────────
export const TODAY_SHIFT: ShiftSummary = {
  shiftType: 'morning',
  date: '2026-11-23',
  targetQty: 320,
  actualQty: 267,
  packingQty: 196,
  reworkQty: 15,
  efficiency: 83.4,
  pacePerHour: 142,
};

// ─── Seeded Smart Task Inbox (Demo Mode) ───────────────────────────────────────
export interface DemoTaskInboxItem {
  id: string;
  category: 'rework_required' | 'ready_for_operation';
  bundleCode: string;
  jobCode: string;
  operation: string;
  availableQuantity: number;
  waitingHours: number;
  location: string;
  priority: 'critical' | 'high' | 'normal';
  actionRoute: string;
}

export const DEMO_TASK_INBOX: DemoTaskInboxItem[] = [
  {
    id: 'demo-task-1',
    category: 'rework_required',
    bundleCode: 'BND-00521',
    jobCode: 'JOB-1001',
    operation: 'quality',
    availableQuantity: 15,
    waitingHours: 14.2,
    location: 'Line 1 · Endline QC Gate',
    priority: 'critical',
    actionRoute: '/(app)/inspections/endline',
  },
  {
    id: 'demo-task-2',
    category: 'ready_for_operation',
    bundleCode: 'BND-00522',
    jobCode: 'JOB-1001',
    operation: 'sewing-out',
    availableQuantity: 180,
    waitingHours: 9.5,
    location: 'Line 1 · Sewing Section',
    priority: 'high',
    actionRoute: '/(app)/(tabs)/scan',
  },
  {
    id: 'demo-task-3',
    category: 'ready_for_operation',
    bundleCode: 'BND-00523',
    jobCode: 'JOB-1001',
    operation: 'ironing',
    availableQuantity: 200,
    waitingHours: 5.1,
    location: 'Line 2 · Finishing & Ironing',
    priority: 'normal',
    actionRoute: '/(app)/(tabs)/scan',
  },
  {
    id: 'demo-task-4',
    category: 'ready_for_operation',
    bundleCode: 'BND-00524',
    jobCode: 'JOB-1002',
    operation: 'packing',
    availableQuantity: 180,
    waitingHours: 3.4,
    location: 'Packing Bay A',
    priority: 'normal',
    actionRoute: '/(app)/packing/handover',
  },
];

// ─── Seeded Shift Handover Summaries (Demo Mode) ───────────────────────────────
export interface DemoShiftHandoverSeed {
  shift: 'morning' | 'evening' | 'overnight';
  shiftWindow: string;
  activeJobs: number;
  pendingWipPieces: number;
  openRework: number;
  pendingInspections: number;
  openExceptions: number;
  criticalExceptions: number;
  lastAcknowledged: {
    actorName: string;
    actorRole: string;
    shiftLabel: string;
    notes: string | null;
    acknowledgedAt: string;
  } | null;
}

export const DEMO_SHIFT_HANDOVERS: Record<'morning' | 'evening' | 'overnight', DemoShiftHandoverSeed> = {
  morning: {
    shift: 'morning',
    shiftWindow: '06:00 - 14:00',
    activeJobs: 3,
    pendingWipPieces: 764,
    openRework: 15,
    pendingInspections: 80,
    openExceptions: 3,
    criticalExceptions: 1,
    lastAcknowledged: {
      actorName: 'Karthik M.',
      actorRole: 'supervisor',
      shiftLabel: 'morning shift',
      notes: 'Line 1 rework (15 pcs) prioritized at Endline QC.',
      acknowledgedAt: '2026-11-23T06:05:00.000Z',
    },
  },
  evening: {
    shift: 'evening',
    shiftWindow: '14:00 - 22:00',
    activeJobs: 3,
    pendingWipPieces: 510,
    openRework: 12,
    pendingInspections: 60,
    openExceptions: 2,
    criticalExceptions: 0,
    lastAcknowledged: null,
  },
  overnight: {
    shift: 'overnight',
    shiftWindow: '22:00 - 06:00 (Overnight)',
    activeJobs: 2,
    pendingWipPieces: 240,
    openRework: 5,
    pendingInspections: 40,
    openExceptions: 1,
    criticalExceptions: 0,
    lastAcknowledged: null,
  },
};

// ─── Production Stages ──────────────────────────────────────────────────────────
export const PRODUCTION_STAGES = [
  { stageName: 'Cutting', stageCode: 'CUT', quantity: 1200, wip: 0, completed: 1200, pending: 0 },
  { stageName: 'Sewing', stageCode: 'SEW', quantity: 1200, wip: 180, completed: 800, pending: 220 },
  { stageName: 'Kaja/Button', stageCode: 'KAJ', quantity: 800, wip: 60, completed: 740, pending: 0 },
  { stageName: 'Ironing', stageCode: 'IRN', quantity: 740, wip: 240, completed: 500, pending: 0 },
  { stageName: 'QC', stageCode: 'QC', quantity: 500, wip: 80, completed: 420, pending: 0 },
  { stageName: 'Packing', stageCode: 'PKG', quantity: 420, wip: 24, completed: 196, pending: 200 },
];

// ─── Helper: get factory data ──────────────────────────────────────────────────
export function getFactory(id: string): Factory | undefined {
  return FACTORIES.find((f) => f.id === id);
}

export function getJob(id: string): Job | undefined {
  return JOBS.find((j) => j.id === id);
}

export function getBundle(id: string): Bundle | undefined {
  return BUNDLES.find((b) => b.id === id);
}

export function getBundleByCode(code: string): Bundle | undefined {
  return BUNDLES.find((b) => b.bundleCode === code);
}

export function getJobBundles(jobId: string): Bundle[] {
  return BUNDLES.filter((b) => b.jobId === jobId);
}

export function getUser(role: string): User | undefined {
  return DEMO_USERS.find((u) => u.role === role);
}
