const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const { tenantStorage } = require('../middleware/tenantContext');


const MODEL_MAPPING = {
  Ingredients:   'ingredient',
  Packaging:     'packaging',
  Products:      'product',
  Orders:        'order',
  Settings:      'setting',
  AuditLog:      'auditLog',
  Customers:     'customer',
  SalesInvoices: 'salesInvoice',
  StockBatches:  'stockBatch',
  SaleReturns:   'saleReturn',
  BillingOrders: 'billingOrder',
  Staff:         'user'
};

const DEFAULT_INGREDIENTS = [
  {id:'ing-1', name:'All-Purpose Flour',    cat:'Dry',       unit:'kg',          rate:48,   updated:'15/01/2024', stockQty:25, minAlert:5},
  {id:'ing-2', name:'Maida',               cat:'Dry',       unit:'kg',          rate:40,   updated:'15/01/2024', stockQty:30, minAlert:5},
  {id:'ing-3', name:'Sugar (Fine)',         cat:'Dry',       unit:'kg',          rate:50,   updated:'10/01/2024', stockQty:20, minAlert:5},
  {id:'ing-4', name:'Powdered Sugar',       cat:'Dry',       unit:'kg',          rate:60,   updated:'10/01/2024', stockQty:12, minAlert:3},
  {id:'ing-5', name:'Cocoa Powder',         cat:'Dry',       unit:'kg',          rate:350,  updated:'12/01/2024', stockQty:6, minAlert:2},
  {id:'ing-6', name:'Baking Powder',        cat:'Dry',       unit:'g',           rate:0.30,   updated:'05/01/2024', stockQty:800, minAlert:200},
  {id:'ing-7', name:'Baking Soda',          cat:'Dry',       unit:'g',           rate:0.20,   updated:'05/01/2024', stockQty:600, minAlert:200},
  {id:'ing-8', name:'Fresh Cream (25% fat)',cat:'Dairy',     unit:'litre',       rate:180,  updated:'18/01/2024', stockQty:8, minAlert:2},
  {id:'ing-9', name:'Whipping Cream',       cat:'Dairy',     unit:'litre',       rate:280,  updated:'18/01/2024', stockQty:6, minAlert:2},
  {id:'ing-10',name:'Amul Butter Unsalted',        cat:'Dairy',     unit:'g',           rate:0.58,  updated:'16/01/2024', stockQty:2000, minAlert:500},
  {id:'ing-11',name:'Cream Cheese',         cat:'Dairy',     unit:'g',           rate:0.85,  updated:'14/01/2024', stockQty:1500, minAlert:300},
  {id:'ing-12',name:'Eggs',                cat:'Dairy',     unit:'piece',       rate:8,    updated:'18/01/2024', stockQty:60, minAlert:24},
  {id:'ing-13',name:'Milk',                cat:'Dairy',     unit:'litre',       rate:60,   updated:'18/01/2024', stockQty:10, minAlert:3},
  {id:'ing-14',name:'Belgian Dark Chocolate',cat:'Chocolate',unit:'kg',         rate:900,  updated:'10/01/2024', stockQty:4, minAlert:1},
  {id:'ing-15',name:'Belgian Milk Chocolate',cat:'Chocolate',unit:'kg',         rate:800,  updated:'10/01/2024', stockQty:3, minAlert:1},
  {id:'ing-16',name:'White Chocolate',      cat:'Chocolate', unit:'kg',          rate:850,  updated:'10/01/2024', stockQty:3, minAlert:1},
  {id:'ing-17',name:'Alphonso Mango Pulp',  cat:'Fruit',     unit:'kg',          rate:250,  updated:'08/01/2024', stockQty:5, minAlert:2},
  {id:'ing-18',name:'Strawberry (fresh)',   cat:'Fruit',     unit:'kg',          rate:200,  updated:'18/01/2024', stockQty:0.5, minAlert:2},
  {id:'ing-19',name:'Kiwi',               cat:'Fruit',     unit:'piece',       rate:30,   updated:'18/01/2024', stockQty:12, minAlert:6},
  {id:'ing-20',name:'Saffron (Kashmiri)',   cat:'Spice',     unit:'gram',        rate:280,   updated:'01/01/2024', stockQty:5, minAlert:1},
  {id:'ing-21',name:'Cardamom Powder',      cat:'Spice',     unit:'50g',         rate:45,   updated:'05/01/2024', stockQty:4, minAlert:1},
  {id:'ing-22',name:'Vanilla Extract',      cat:'Flavour',   unit:'30ml',        rate:80,   updated:'05/01/2024', stockQty:3, minAlert:1},
  {id:'ing-23',name:'Lotus Biscoff',        cat:'Add-in',    unit:'250g pack',   rate:220,  updated:'12/01/2024', stockQty:6, minAlert:2},
  {id:'ing-24',name:'Nutella',             cat:'Add-in',    unit:'350g',        rate:280,  updated:'12/01/2024', stockQty:4, minAlert:1},
  {id:'ing-25',name:'Walnuts (California)', cat:'Nuts',      unit:'kg',          rate:900,  updated:'06/01/2024', stockQty:2, minAlert:1},
  {id:'ing-26',name:'Pistachios (raw)',     cat:'Nuts',      unit:'kg',          rate:1200, updated:'06/01/2024', stockQty:0, minAlert:1},
];

const DEFAULT_PACKAGING = [
  {id:'pack-1', name:'Cake Box 500g',       type:'Box',       size:'6×6 inch',   rate:35,  vendor:'LocalSupply', stockQty:40, minAlert:10},
  {id:'pack-2', name:'Cake Box 1kg',        type:'Box',       size:'8×8 inch',   rate:45,  vendor:'LocalSupply', stockQty:45, minAlert:10},
  {id:'pack-3', name:'Cake Box 2kg',        type:'Box',       size:'10×10 inch', rate:60,  vendor:'LocalSupply', stockQty:25, minAlert:8},
  {id:'pack-4', name:'Brownie Box (8pc)',   type:'Box',       size:'Standard',   rate:25,  vendor:'LocalSupply', stockQty:30, minAlert:8},
  {id:'pack-5', name:'Cookie Box (12pc)',   type:'Box',       size:'Standard',   rate:30,  vendor:'LocalSupply', stockQty:30, minAlert:8},
  {id:'pack-6', name:'Chocolate Box (10pc)',type:'Box',       size:'Luxury',     rate:55,  vendor:'GiftPackaging', stockQty:15, minAlert:5},
  {id:'pack-7', name:'Cake Board 6"',       type:'Board',     size:'6 inch',     rate:8,   vendor:'LocalSupply', stockQty:60, minAlert:15},
  {id:'pack-8', name:'Cake Board 8"',       type:'Board',     size:'8 inch',     rate:12,  vendor:'LocalSupply', stockQty:55, minAlert:15},
  {id:'pack-9', name:'Cake Board 10"',      type:'Board',     size:'10 inch',    rate:16,  vendor:'LocalSupply', stockQty:40, minAlert:10},
  {id:'pack-10',name:'Carry Bag (small)',   type:'Bag',       size:'Small',      rate:15,  vendor:'PrintedBags', stockQty:50, minAlert:12},
  {id:'pack-11',name:'Carry Bag (large)',   type:'Bag',       size:'Large',      rate:22,  vendor:'PrintedBags', stockQty:35, minAlert:10},
  {id:'pack-12',name:'BlissOven Sticker',   type:'Sticker',   size:'Standard',   rate:3,   vendor:'PrintShop', stockQty:200, minAlert:50},
  {id:'pack-13',name:'Message Card',        type:'Card',      size:'A6',         rate:5,   vendor:'PrintShop', stockQty:100, minAlert:25},
  {id:'pack-14',name:'Thank-you Card',      type:'Card',      size:'Small',      rate:4,   vendor:'PrintShop', stockQty:90, minAlert:25},
  {id:'pack-15',name:'Ribbon',             type:'Accessory', size:'1m',         rate:8,   vendor:'LocalSupply', stockQty:30, minAlert:8},
  {id:'pack-16',name:'Tissue / Filler Paper',type:'Filler',  size:'Sheet',      rate:2,   vendor:'LocalSupply', stockQty:120, minAlert:30},
];

const DEFAULT_PRODUCTS = [
  {id:'prod-1', name:'Rasmalai Cake',        cat:'Fusion Cake',    emoji:'🎂', cost:520, sell:950, margin:83},
  {id:'prod-2', name:'Gulab Jamun Cake',     cat:'Fusion Cake',    emoji:'🍮', cost:480, sell:850, margin:77},
  {id:'prod-3', name:'Fruit Cake (500g)',    cat:'Signature Cake', emoji:'🍓', cost:380, sell:650, margin:71},
  {id:'prod-4', name:'Classic Chocolate Cake',cat:'Celebration Cake',emoji:'🍫',cost:320,sell:550,margin:72},
  {id:'prod-5', name:'Fudgy Brownie Box (8pc)',cat:'Brownie Box',  emoji:'🟫', cost:280, sell:499, margin:78},
  {id:'prod-6', name:'Walnut Brownie Box',   cat:'Brownie Box',    emoji:'🌰', cost:300, sell:549, margin:83},
  {id:'prod-7', name:'Oreo Cheesecake',      cat:'Cheesecake',     emoji:'🍰', cost:420, sell:750, margin:79},
  {id:'prod-8', name:'Mango Cake',           cat:'Fusion Cake',    emoji:'🥭', cost:360, sell:650, margin:81},
  {id:'prod-9', name:'Kesar Pista Cake',     cat:'Fusion Cake',    emoji:'⭐', cost:500, sell:900, margin:80},
  {id:'prod-10',name:'Artisan Bread Loaf',   cat:'Homemade Bread', emoji:'🍞', cost:95,  sell:180, margin:89},
  {id:'prod-11',name:'Cookie Box (12pc)',    cat:'Cookie Box',     emoji:'🍪', cost:220, sell:399, margin:81},
  {id:'prod-12',name:'Chocolate Box (10pc)', cat:'Chocolate Box',  emoji:'🍬', cost:350, sell:649, margin:85},
];

// These MUST match the current settings shape the frontend uses
// (see DEFAULT_LABOUR / DEFAULT_OVERHEAD in frontend/js/app.js).
// The previous legacy shapes ({rates,times} / {fixed,toggles}) made every
// newly seeded bakery fall back to phantom defaults in the settings UI.
const DEFAULT_LABOUR = {
  roles: [
    { role: 'Baker', staffCount: 2, monthlySalary: 30000 },
    { role: 'Cake Decorator', staffCount: 1, monthlySalary: 35000 },
    { role: 'Production Helper', staffCount: 2, monthlySalary: 18000 }
  ],
  workingDays: 26,
  workingHours: 8,
  productiveTimePct: 75
};

const DEFAULT_OVERHEAD = {
  roles: [
    { role: 'Cashier & Sales', staffCount: 1, monthlySalary: 18000 },
    { role: 'Delivery Partner', staffCount: 1, monthlySalary: 15000 }
  ],
  occupancy: { rent: 15000, society: 1000, other: 0 },
  utilities: { electricity: 3000, gas: 1500, water: 500, fuel: 500, other: 0 },
  admin: { internetPhone: 800, software: 1200, professional: 1000, insurance: 500, other: 0 },
  marketing: { promo: 1500, commission: 2000, other: 0 },
  delivery: { fuel: 1000, thirdParty: 1500, other: 0 },
  maintenance: { repairs: 1000, cleaning: 1000, misc: 500 }
};

class SheetsClient {
  constructor() {
    this.prisma = null;
    this.pool = null;
    this.adapter = null;
    this.defaultTenantId = 'default-tenant-uuid';
  }

  async init() {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('DATABASE_URL not set in .env');

    this.pool = new Pool({ connectionString: databaseUrl });
    this.adapter = new PrismaPg(this.pool);
    const basePrisma = new PrismaClient({ adapter: this.adapter });

    // Extend Prisma client to automatically inject tenantId on all scoped database queries
    this.prisma = basePrisma.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            const store = tenantStorage.getStore();
            const role = store?.role;

            // Platform administrators bypass all tenant scoping to allow global operations
            if (role === 'platform_admin') {
              return query(args);
            }

            const bypassModels = ['Tenant', 'PlatformAdmin', 'EmailOtp', 'BillingOrder'];
            if (bypassModels.includes(model)) {
              return query(args);
            }

            const tenantId = store?.tenantId;
            if (tenantId) {
              // Scoping reads
              if (['findMany', 'findFirst', 'findUnique', 'count', 'aggregate', 'groupBy'].includes(operation)) {
                args.where = args.where || {};
                args.where.tenantId = tenantId;
              }
              // Scoping creates
              else if (operation === 'create') {
                args.data = args.data || {};
                args.data.tenantId = tenantId;
              }
              else if (operation === 'createMany') {
                if (Array.isArray(args.data)) {
                  args.data.forEach(item => {
                    item.tenantId = tenantId;
                  });
                } else if (args.data) {
                  args.data.tenantId = tenantId;
                }
              }
              // Scoping updates/deletes/upserts
              else if (['update', 'updateMany', 'delete', 'deleteMany', 'upsert'].includes(operation)) {
                args.where = args.where || {};
                args.where.tenantId = tenantId;
                if (operation === 'upsert') {
                  args.create = args.create || {};
                  args.create.tenantId = tenantId;
                  args.update = args.update || {};
                  args.update.tenantId = tenantId;
                }
              }
            }
            return query(args);
          }
        }
      }
    });

    // Verify DB connection
    await basePrisma.$connect();

    // Create the default sequence for concurrent invoice numbering
    await basePrisma.$executeRawUnsafe('CREATE SEQUENCE IF NOT EXISTS "SalesInvoice_invoiceNumber_seq" START 1000;');

    // Ensure default tenant exists
    await basePrisma.tenant.upsert({
      where: { googleId: 'default-google-id' },
      update: {},
      create: {
        id: this.defaultTenantId,
        name: 'Default Bakery',
        googleId: 'default-google-id',
        email: 'default@bakeflow.com',
        status: 'active',
        plan: 'free'
      }
    });

    // Ensure demo tenant exists (for Try Demo button)
    const demoTenantId = process.env.DEMO_TENANT_ID || 'd0000000-0000-0000-0000-000000000001';
    try {
      await basePrisma.tenant.upsert({
        where: { googleId: 'demo-google-id-bakeflow' },
        update: {},
        create: {
          id: demoTenantId,
          name: 'Demo Bakery',
          googleId: 'demo-google-id-bakeflow',
          email: 'demo@bakeflow.app',
          status: 'active',
          plan: 'free'
        }
      });
    } catch (e) {
      console.warn('[Init] Could not create demo tenant:', e.message);
    }

    // Seed defaults if tables are empty
    await this._seedDefaults();

    // Seed demo tenant data (idempotent)
    await this._seedDemoTenant(demoTenantId);

    // Ensure the Tier 3 (live bakery) demo tenant exists + is seeded
    const liveDemoTenantId = process.env.DEMO_LIVE_TENANT_ID || 'd0000000-0000-0000-0000-000000000002';
    try {
      await basePrisma.tenant.upsert({
        where: { googleId: 'demo-live-google-id-bakeflow' },
        update: {},
        create: {
          id: liveDemoTenantId,
          name: 'Demo Live Bakery',
          googleId: 'demo-live-google-id-bakeflow',
          email: 'demo-live@bakeflow.app',
          status: 'active',
          plan: 'free'
        }
      });
      await this._seedDemoLiveTenant(liveDemoTenantId);
    } catch (e) {
      console.warn('[Init] Could not create live demo tenant:', e.message);
    }
  }

  async _seedDefaults() {
    const ingCount = await this.prisma.ingredient.count();
    if (ingCount === 0) {
      console.log('  📋 Seeding default ingredients...');
      for (const item of DEFAULT_INGREDIENTS) {
        const history = [{ date: item.updated || new Date().toLocaleDateString('en-IN'), timestamp: Date.now(), oldRate: 0, newRate: item.rate }];
        await this.prisma.ingredient.create({
          data: {
            id: item.id,
            tenantId: this.defaultTenantId,
            name: item.name,
            cat: item.cat,
            unit: item.unit,
            rate: item.rate,
            updated: item.updated,
            rateHistory: history,
            stockQty: item.stockQty || 0,
            minAlert: item.minAlert || 0
          }
        });
      }
    }

    const packCount = await this.prisma.packaging.count();
    if (packCount === 0) {
      console.log('  📦 Seeding default packaging...');
      for (const item of DEFAULT_PACKAGING) {
        const history = [{ date: new Date().toLocaleDateString('en-IN'), timestamp: Date.now(), oldRate: 0, newRate: item.rate }];
        await this.prisma.packaging.create({
          data: {
            id: item.id,
            tenantId: this.defaultTenantId,
            name: item.name,
            type: item.type,
            size: item.size,
            rate: item.rate,
            vendor: item.vendor,
            rateHistory: history,
            stockQty: item.stockQty || 0,
            minAlert: item.minAlert || 0
          }
        });
      }
    }

    const prodCount = await this.prisma.product.count();
    if (prodCount === 0) {
      console.log('  🛒 Seeding default products...');
      for (const item of DEFAULT_PRODUCTS) {
        await this.prisma.product.create({
          data: {
            id: item.id,
            tenantId: this.defaultTenantId,
            name: item.name,
            cat: item.cat,
            emoji: item.emoji,
            cost: item.cost,
            sell: item.sell,
            margin: item.margin
          }
        });
      }
    }

    const setHasLabour = await this.prisma.setting.findUnique({
      where: { key_tenantId: { key: 'labour', tenantId: this.defaultTenantId } }
    });
    if (!setHasLabour) {
      await this.prisma.setting.create({
        data: { key: 'labour', tenantId: this.defaultTenantId, value: DEFAULT_LABOUR }
      });
    }

    const setHasOverhead = await this.prisma.setting.findUnique({
      where: { key_tenantId: { key: 'overhead', tenantId: this.defaultTenantId } }
    });
    if (!setHasOverhead) {
      await this.prisma.setting.create({
        data: { key: 'overhead', tenantId: this.defaultTenantId, value: DEFAULT_OVERHEAD }
      });
    }
  }

  // Seed demo tenant with sample data so the Try Demo experience is rich.
  // Every row is UPSERTED by its fixed demo-* id and each item is isolated in
  // its own try/catch. This matters: seed ids are global primary keys, so a
  // stray demo-* row left under another tenant (e.g. by an old data-layer bug)
  // makes a plain create() throw a unique-constraint error — and with a single
  // shared try/catch that one bad row used to abort the ENTIRE seed, leaving
  // the freshly reset demo tenant completely empty. Upserts adopt stray rows
  // back into the demo tenant, and a failure on one item can no longer take
  // the rest of the seed down with it.
  async _seedDemoTenant(demoTenantId) {
    try {
      await this._seedIngredientsAndPackaging(demoTenantId, 'demo-');

      console.log('  🛒 Seeding demo products...');
      for (const item of DEFAULT_PRODUCTS) {
        const data = {
          id: `demo-${item.id}`,
          tenantId: demoTenantId,
          name: item.name, cat: item.cat, emoji: item.emoji,
          cost: item.cost, sell: item.sell, margin: item.margin,
          deleted: false, deletedAt: null
        };
        try { await this.prisma.product.upsert({ where: { id: data.id }, create: data, update: data }); }
        catch (e) { console.warn('  [Demo Seed] product', data.id, 'failed:', e.message); }
      }

      await this._seedSettings(demoTenantId);

      // Seed sample customers
      const custCount = await this.prisma.customer.count({ where: { tenantId: demoTenantId } });
      if (custCount === 0) {
        const today = new Date().toLocaleDateString('en-IN');
        const demoCustomers = [
          { id: 'demo-cust-1', name: 'Priya Sharma', phone: '9876543210', email: 'priya@example.com', city: 'Pune', address: '12, MG Road, Pune', notes: 'Prefers eggless cakes', totalOrders: 5, totalValue: 4250, lastOrderDate: today, createdAt: today },
          { id: 'demo-cust-2', name: 'Rohan Mehta', phone: '9812345678', email: 'rohan@example.com', city: 'Mumbai', address: '45, Linking Road, Mumbai', notes: '', totalOrders: 3, totalValue: 2800, lastOrderDate: today, createdAt: today },
          { id: 'demo-cust-3', name: 'Ananya Gupta', phone: '9998877665', email: 'ananya@example.com', city: 'Delhi', address: '7, Civil Lines, Delhi', notes: 'Allergic to nuts', totalOrders: 8, totalValue: 6900, lastOrderDate: today, createdAt: today },
        ];
        for (const c of demoCustomers) {
          const data = { ...c, tenantId: demoTenantId, deleted: false, deletedAt: null };
          try { await this.prisma.customer.upsert({ where: { id: data.id }, create: data, update: data }); }
          catch (e) { console.warn('  [Demo Seed] customer', data.id, 'failed:', e.message); }
        }
      }

      // Seed sample sales invoices
      const saleCount = await this.prisma.salesInvoice.count({ where: { tenantId: demoTenantId } });
      if (saleCount === 0) {
        const today = new Date().toLocaleDateString('en-IN');
        const demoSales = [
          {
            id: 'demo-sale-1', tenantId: demoTenantId,
            invoiceNumber: 'INV-9001',
            customerId: 'demo-cust-1',
            customerName: 'Priya Sharma', customerPhone: '9876543210', customerCity: 'Pune',
            items: [{ name: 'Rasmalai Cake (1kg)', qty: 1, rate: 950, amount: 950 }, { name: 'Cake Box 1kg', qty: 1, rate: 45, amount: 45 }],
            subtotal: 995, discountAmt: 50, gstPct: 0, gstAmt: 0, totalAmount: 945,
            paymentMethod: 'UPI', notes: 'Anniversary cake', date: today,
            timestamp: Date.now() - 86400000,
            createdBy: 'Demo User', createdByEmail: 'demo@bakeflow.app',
            inventoryDeducted: false, whatsappSent: false, deleted: false, deletedAt: null
          },
          {
            id: 'demo-sale-2', tenantId: demoTenantId,
            invoiceNumber: 'INV-9002',
            customerId: 'demo-cust-3',
            customerName: 'Ananya Gupta', customerPhone: '9998877665', customerCity: 'Delhi',
            items: [{ name: 'Fudgy Brownie Box (8pc)', qty: 2, rate: 499, amount: 998 }, { name: 'Message Card', qty: 2, rate: 5, amount: 10 }],
            subtotal: 1008, discountAmt: 0, gstPct: 0, gstAmt: 0, totalAmount: 1008,
            paymentMethod: 'Cash', notes: '', date: today,
            timestamp: Date.now() - 43200000,
            createdBy: 'Demo User', createdByEmail: 'demo@bakeflow.app',
            inventoryDeducted: false, whatsappSent: false, deleted: false, deletedAt: null
          }
        ];
        for (const s of demoSales) {
          try { await this.prisma.salesInvoice.upsert({ where: { id: s.id }, create: s, update: s }); }
          catch (e) { console.warn('  [Demo Seed] salesInvoice', s.id, 'failed:', e.message); }
        }
      }

      // Seed sample orders
      const orderCount = await this.prisma.order.count({ where: { tenantId: demoTenantId } });
      if (orderCount === 0) {
        const today = new Date().toLocaleDateString('en-IN');
        const demoOrders = [
          {
            id: 'demo-order-1',
            tenantId: demoTenantId,
            name: 'Belgian Truffle Birthday Cake (1kg)',
            category: 'cake',
            date: today,
            timestamp: Date.now() - 3600000 * 2,
            orderData: {
              id: 'demo-order-1',
              name: 'Belgian Truffle Birthday Cake (1kg)',
              category: 'cake',
              date: today,
              timestamp: Date.now() - 3600000 * 2,
              summary: { totalCost: 460, sellingPrice: 950, profitPct: 51.6 }
            },
            deleted: false, deletedAt: null
          },
          {
            id: 'demo-order-2',
            tenantId: demoTenantId,
            name: 'Lotus Biscoff Cheesecake (500g)',
            category: 'fusion-cake',
            date: today,
            timestamp: Date.now() - 3600000 * 6,
            orderData: {
              id: 'demo-order-2',
              name: 'Lotus Biscoff Cheesecake (500g)',
              category: 'fusion-cake',
              date: today,
              timestamp: Date.now() - 3600000 * 6,
              summary: { totalCost: 380, sellingPrice: 750, profitPct: 49.3 }
            },
            deleted: false, deletedAt: null
          }
        ];
        for (const o of demoOrders) {
          try { await this.prisma.order.upsert({ where: { id: o.id }, create: o, update: o }); }
          catch (e) { console.warn('  [Demo Seed] order', o.id, 'failed:', e.message); }
        }
      }

      // Seed sample staff member
      const userCount = await this.prisma.user.count({ where: { tenantId: demoTenantId } });
      if (userCount === 0) {
        const data = {
          id: 'demo-user-1',
          tenantId: demoTenantId,
          name: 'Chef Rahul',
          username: 'chef_rahul',
          role: 'employee',
          authMethod: 'password',
          active: true,
          deleted: false, deletedAt: null
        };
        try { await this.prisma.user.upsert({ where: { id: data.id }, create: data, update: data }); }
        catch (e) { console.warn('  [Demo Seed] user', data.id, 'failed:', e.message); }
      }

      console.log('  ✅ Demo tenant seeded.');
    } catch (err) {
      console.warn('[Demo Seed] Failed:', err.message);
    }
  }


  // Reset demo tenant — wipe all data and re-seed fresh defaults
  // Called on every new demo login so each session starts clean
  async _resetAndSeedDemoTenant(demoTenantId) {
    try {
      console.log('🔄 Resetting demo tenant data...');
      // Delete in order of FK dependencies
      try { await this.prisma.userSession.deleteMany({ where: { user: { tenantId: demoTenantId } } }); } catch(e) {}
      try { await this.prisma.user.deleteMany({ where: { tenantId: demoTenantId } }); } catch(e) {}
      await this.prisma.auditLog.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.saleReturn.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.stockBatch.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.salesInvoice.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.customer.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.order.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.product.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.packaging.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.ingredient.deleteMany({ where: { tenantId: demoTenantId } });
      await this.prisma.setting.deleteMany({ where: { tenantId: demoTenantId } });
      console.log('  🗑️  Demo data cleared. Re-seeding...');
      await this._seedDemoTenant(demoTenantId);
    } catch (err) {
      console.warn('[Demo Reset] Failed:', err.message);
      // Fall back to seed only (don't crash login on reset failure)
      await this._seedDemoTenant(demoTenantId);
    }
  }

  // Shared by both demo tenants: the default ingredient + packaging
  // catalogues, under a per-tenant id prefix (ids are global, so the
  // two demos must never share one).
  async _seedIngredientsAndPackaging(tenantId, prefix) {
    console.log('  📋 Seeding demo ingredients...');
    for (const item of DEFAULT_INGREDIENTS) {
      const history = [{ date: item.updated || new Date().toLocaleDateString('en-IN'), timestamp: Date.now(), oldRate: 0, newRate: item.rate }];
      const data = {
        id: `${prefix}${item.id}`,
        tenantId,
        name: item.name, cat: item.cat, unit: item.unit,
        rate: item.rate, updated: new Date().toLocaleDateString('en-IN'),
        rateHistory: history, stockQty: item.stockQty || 0, minAlert: item.minAlert || 0,
        deleted: false, deletedAt: null
      };
      try { await this.prisma.ingredient.upsert({ where: { id: data.id }, create: data, update: data }); }
      catch (e) { console.warn('  [Demo Seed] ingredient', data.id, 'failed:', e.message); }
    }

    console.log('  📦 Seeding demo packaging...');
    for (const item of DEFAULT_PACKAGING) {
      const history = [{ date: new Date().toLocaleDateString('en-IN'), timestamp: Date.now(), oldRate: 0, newRate: item.rate }];
      const data = {
        id: `${prefix}${item.id}`,
        tenantId,
        name: item.name, type: item.type, size: item.size,
        rate: item.rate, vendor: item.vendor,
        rateHistory: history, stockQty: item.stockQty || 0, minAlert: item.minAlert || 0,
        deleted: false, deletedAt: null
      };
      try { await this.prisma.packaging.upsert({ where: { id: data.id }, create: data, update: data }); }
      catch (e) { console.warn('  [Demo Seed] packaging', data.id, 'failed:', e.message); }
    }
  }

  // Settings use a (key, tenantId) compound key, so they can never
  // collide across tenants — create-if-missing is safe and preserves
  // any values a demo visitor has saved when the server restarts.
  async _seedSettings(tenantId) {
    const setHasLabour = await this.prisma.setting.findUnique({
      where: { key_tenantId: { key: 'labour', tenantId } }
    });
    if (!setHasLabour) {
      await this.prisma.setting.create({ data: { key: 'labour', tenantId, value: DEFAULT_LABOUR } });
    }
    const setHasOverhead = await this.prisma.setting.findUnique({
      where: { key_tenantId: { key: 'overhead', tenantId } }
    });
    if (!setHasOverhead) {
      await this.prisma.setting.create({ data: { key: 'overhead', tenantId, value: DEFAULT_OVERHEAD } });
    }
  }

  // Tier 3 demo — a counter ("live") bakery whose shelf tells the
  // Ready Stock story: this morning the baker made 2 pineapple cakes,
  // cut one into 6 pastries and kept one whole. Retail register items
  // (candles, poppers, toppers) sit alongside, one already low.
  async _seedDemoLiveTenant(liveTenantId) {
    try {
      const DAY = 86400000;
      const now = Date.now();
      const today = new Date(now).toLocaleDateString('en-IN');

      await this._seedIngredientsAndPackaging(liveTenantId, 'demolive-');
      await this._seedSettings(liveTenantId);

      console.log('  🛒 Seeding live-demo products...');
      const margin = (cost, sell) => cost > 0 ? Math.round(((sell - cost) / cost) * 100) : 0;
      const liveProducts = [
        { id: 'demolive-prod-pineapple-cake', name: 'Pineapple Cake', cat: 'Cakes', emoji: '🍍', cost: 400, sell: 1100, trackStock: true, shelfLifeDays: 3, lowStockAt: 2 },
        { id: 'demolive-prod-pineapple-pastry', name: 'Pineapple Pastry', cat: 'Pastries', emoji: '🧁', cost: 67, sell: 180, trackStock: true, shelfLifeDays: 2, lowStockAt: 4 },
        { id: 'demolive-prod-cookies', name: 'Choco Chip Cookies', cat: 'Cookies', emoji: '🍪', cost: 60, sell: 150, trackStock: true, shelfLifeDays: 15, lowStockAt: 6 },
        { id: 'demolive-prod-candles', name: 'Birthday Candles', cat: 'Retail', emoji: '🕯️', cost: 10, sell: 25, trackStock: true, isRetail: true, lowStockAt: 10 },
        { id: 'demolive-prod-poppers', name: 'Party Poppers', cat: 'Retail', emoji: '🎉', cost: 15, sell: 40, trackStock: true, isRetail: true, lowStockAt: 10 },
        { id: 'demolive-prod-topper', name: 'Cake Topper', cat: 'Retail', emoji: '🎂', cost: 45, sell: 120, trackStock: true, isRetail: true, lowStockAt: 5 },
        { id: 'demolive-prod-redvelvet', name: 'Red Velvet Cake', cat: 'Cakes', emoji: '❤️', cost: 550, sell: 1400 },
        { id: 'demolive-prod-cupcake', name: 'Vanilla Cupcake', cat: 'Cupcakes', emoji: '🧁', cost: 45, sell: 120 },
      ];
      for (const p of liveProducts) {
        const data = {
          id: p.id, tenantId: liveTenantId,
          name: p.name, cat: p.cat, emoji: p.emoji,
          cost: p.cost, sell: p.sell, margin: margin(p.cost, p.sell),
          trackStock: !!p.trackStock, shelfLifeDays: p.shelfLifeDays ?? null,
          isRetail: !!p.isRetail, lowStockAt: p.lowStockAt ?? null,
          deleted: false, deletedAt: null
        };
        try { await this.prisma.product.upsert({ where: { id: data.id }, create: data, update: data }); }
        catch (e) { console.warn('  [Live Demo Seed] product', data.id, 'failed:', e.message); }
      }

      console.log('  📦 Seeding live-demo stock batches...');
      const liveBatches = [
        // The pineapple scenario: 2 cakes made today, 1 already cut.
        { id: 'demolive-batch-cake', productId: 'demolive-prod-pineapple-cake', qty: 1, qtyInitial: 2, unitCost: 400, producedAt: now, expiresAt: now + 3 * DAY, kind: 'produced', sourceBatchId: null },
        { id: 'demolive-batch-pastry', productId: 'demolive-prod-pineapple-pastry', qty: 6, qtyInitial: 6, unitCost: 66.67, producedAt: now, expiresAt: now + 2 * DAY, kind: 'cut', sourceBatchId: 'demolive-batch-cake' },
        { id: 'demolive-batch-cookies', productId: 'demolive-prod-cookies', qty: 12, qtyInitial: 12, unitCost: 60, producedAt: now - DAY, expiresAt: now + 14 * DAY, kind: 'produced', sourceBatchId: null },
        { id: 'demolive-batch-candles', productId: 'demolive-prod-candles', qty: 48, qtyInitial: 48, unitCost: 10, producedAt: now - 2 * DAY, expiresAt: null, kind: 'retail', sourceBatchId: null },
        { id: 'demolive-batch-poppers', productId: 'demolive-prod-poppers', qty: 25, qtyInitial: 25, unitCost: 15, producedAt: now - 2 * DAY, expiresAt: null, kind: 'retail', sourceBatchId: null },
        { id: 'demolive-batch-topper', productId: 'demolive-prod-topper', qty: 4, qtyInitial: 4, unitCost: 45, producedAt: now - 2 * DAY, expiresAt: null, kind: 'retail', sourceBatchId: null },
      ];
      for (const b of liveBatches) {
        const data = {
          ...b, tenantId: liveTenantId,
          producedDate: new Date(b.producedAt).toLocaleDateString('en-IN'),
          status: 'active', writtenOffQty: 0, writtenOffCost: 0,
          deleted: false, deletedAt: null
        };
        try { await this.prisma.stockBatch.upsert({ where: { id: data.id }, create: data, update: data }); }
        catch (e) { console.warn('  [Live Demo Seed] batch', data.id, 'failed:', e.message); }
      }

      // Customers + one saved costing (Pineapple Cake) so "Mark as
      // Produced" works end to end in this demo.
      const custCount = await this.prisma.customer.count({ where: { tenantId: liveTenantId } });
      if (custCount === 0) {
        const demoCustomers = [
          { id: 'demolive-cust-1', name: 'Sneha Kulkarni', phone: '9822011223', email: 'sneha@example.com', city: 'Pune', address: '3, FC Road, Pune', notes: 'Counter regular', totalOrders: 12, totalValue: 5400, lastOrderDate: today, createdAt: today },
          { id: 'demolive-cust-2', name: 'Arjun Patel', phone: '9898044556', email: 'arjun@example.com', city: 'Ahmedabad', address: '21, CG Road, Ahmedabad', notes: '', totalOrders: 4, totalValue: 2350, lastOrderDate: today, createdAt: today },
        ];
        for (const c of demoCustomers) {
          const data = { ...c, tenantId: liveTenantId, deleted: false, deletedAt: null };
          try { await this.prisma.customer.upsert({ where: { id: data.id }, create: data, update: data }); }
          catch (e) { console.warn('  [Live Demo Seed] customer', data.id, 'failed:', e.message); }
        }
      }
      const orderCount = await this.prisma.order.count({ where: { tenantId: liveTenantId } });
      if (orderCount === 0) {
        const orderData = {
          id: 'demolive-order-1',
          name: 'Pineapple Cake',
          category: 'cake',
          date: today,
          timestamp: now - 3600000,
          batchSize: 1,
          ingredients: [
            { name: 'All-Purpose Flour', qty: 250, unit: 'g' },
            { name: 'Amul Butter Unsalted', qty: 125, unit: 'g' },
            { name: 'Sugar (Fine)', qty: 200, unit: 'g' },
            { name: 'Fresh Cream (25% fat)', qty: 0.3, unit: 'litre' },
          ],
          packaging: [],
          decorations: [],
          summary: { totalCost: 400, sellingPrice: 1100, profitPct: 63.6 }
        };
        try {
          await this.prisma.order.upsert({
            where: { id: 'demolive-order-1' },
            create: { id: 'demolive-order-1', tenantId: liveTenantId, name: 'Pineapple Cake', category: 'cake', date: today, timestamp: now - 3600000, orderData, deleted: false, deletedAt: null },
            update: { orderData },
          });
        } catch (e) { console.warn('  [Live Demo Seed] order failed:', e.message); }
      }
    } catch (err) {
      console.warn('[Live Demo Seed] Failed:', err.message);
    }
  }

  // Reset the Tier 3 demo tenant — same contract as the core demo:
  // wipe everything and re-seed on every live-demo login.
  async _resetAndSeedDemoLiveTenant(liveTenantId) {
    try {
      console.log('🔄 Resetting live demo tenant data...');
      try { await this.prisma.userSession.deleteMany({ where: { user: { tenantId: liveTenantId } } }); } catch(e) {}
      try { await this.prisma.user.deleteMany({ where: { tenantId: liveTenantId } }); } catch(e) {}
      await this.prisma.auditLog.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.saleReturn.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.stockBatch.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.salesInvoice.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.customer.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.order.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.product.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.packaging.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.ingredient.deleteMany({ where: { tenantId: liveTenantId } });
      await this.prisma.setting.deleteMany({ where: { tenantId: liveTenantId } });
      console.log('  🗑️  Live demo data cleared. Re-seeding...');
      await this._seedDemoLiveTenant(liveTenantId);
    } catch (err) {
      console.warn('[Live Demo Reset] Failed:', err.message);
      await this._seedDemoLiveTenant(liveTenantId);
    }
  }

  _formatForDb(sheetName, data) {
    const NUMERIC_FIELDS = new Set([
      'rate', 'cost', 'sell', 'margin', 'timestamp', 'deletedAt',
      'stockQty', 'minAlert',
      'totalOrders', 'totalValue',
      'subtotal', 'discountAmt', 'gstPct', 'gstAmt', 'totalAmount',
    ]);
    const BOOLEAN_FIELDS = new Set(['deleted', 'active', 'inventoryDeducted', 'whatsappSent']);

    const formatted = {};
    for (const key in data) {
      let val = data[key];
      if (NUMERIC_FIELDS.has(key)) {
        formatted[key] = val !== '' && val !== null && val !== undefined ? Number(val) : 0;
      } else if (BOOLEAN_FIELDS.has(key)) {
        formatted[key] = val === true || val === 'true';
      } else {
        formatted[key] = val;
      }
    }
    return formatted;
  }

  async getAll(sheetName) {
    const modelName = MODEL_MAPPING[sheetName];
    if (!modelName) throw new Error(`Model mapping not found for sheet ${sheetName}`);

    const rows = await this.prisma[modelName].findMany({
      where: { tenantId: this.defaultTenantId }
    });

    return rows.map(row => {
      const obj = { ...row };
      obj._rowIndex = row.id || row.key; // transparently maps rowIndex to actual string key/ID
      return obj;
    });
  }

  async append(sheetName, obj) {
    const modelName = MODEL_MAPPING[sheetName];
    if (!modelName) throw new Error(`Model mapping not found for sheet ${sheetName}`);

    const { _rowIndex, ...data } = obj;
    data.tenantId = this.defaultTenantId;

    const formattedData = this._formatForDb(sheetName, data);

    await this.prisma[modelName].create({
      data: formattedData
    });
  }

  async updateRow(sheetName, rowIndex, obj) {
    const modelName = MODEL_MAPPING[sheetName];
    if (!modelName) throw new Error(`Model mapping not found for sheet ${sheetName}`);

    const { _rowIndex, id, key, ...data } = obj;
    // Never force the default tenantId into update data. Callers pass the row
    // they loaded (already carrying its own tenantId), and the Prisma tenant
    // extension scopes the WHERE clause to the caller's tenant. Forcing
    // 'default-tenant-uuid' here silently moved the record into the default
    // tenant on every update, so it vanished from its real owner's account.

    const formattedData = this._formatForDb(sheetName, data);

    if (sheetName === 'Settings') {
      const store = tenantStorage.getStore();
      const tid = obj.tenantId || store?.tenantId || this.defaultTenantId;
      await this.prisma.setting.update({
        where: { key_tenantId: { key: rowIndex, tenantId: tid } },
        data: formattedData
      });
    } else {
      await this.prisma[modelName].update({
        where: { id: rowIndex },
        data: formattedData
      });
    }
  }

  async deleteRow(sheetName, rowIndex) {
    const modelName = MODEL_MAPPING[sheetName];
    if (!modelName) throw new Error(`Model mapping not found for sheet ${sheetName}`);

    if (sheetName === 'Settings') {
      const store = tenantStorage.getStore();
      const tid = store?.tenantId || this.defaultTenantId;
      await this.prisma.setting.delete({
        where: { key_tenantId: { key: rowIndex, tenantId: tid } }
      });
    } else {
      await this.prisma[modelName].delete({
        where: { id: rowIndex }
      });
    }
  }

  async nextInvoiceNumber() {
    const year = new Date().getFullYear();
    const [result] = await this.prisma.$queryRawUnsafe('SELECT nextval(\'"SalesInvoice_invoiceNumber_seq"\')');
    const num = String(result.nextval).padStart(4, '0');
    return `INV-${year}-${num}`;
  }

  async addLog(action, details, employeeName = '', employeeEmail = '', entityType = '', entityId = '') {
    await this.append('AuditLog', {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      timestamp: Date.now(),
      date: new Date().toLocaleDateString('en-IN'),
      time: new Date().toLocaleTimeString('en-IN'),
      employeeName,
      employeeEmail,
      action,
      details: details || '',
      entityType,
      entityId,
    });
  }

  // Resolve WHO performed a request from the verified JWT (req.user) — never
  // from client-supplied headers, which anyone can spoof and which the
  // frontend often doesn't send (those logs used to read "Unknown").
  // The returned name carries the role in brackets, e.g. "Asha (Employee)" or
  // "Kartik Garg (Owner)", so the Audit Log page shows at a glance whether an
  // action was done by the owner or by a staff member.
  actorFromReq(req) {
    const u = (req && req.user) || {};
    const name = u.name || u.username || 'Unknown';
    const email = u.email || '';
    const raw = String(u.role || '').toLowerCase();
    const role = raw === 'employee' ? 'Employee'
      : raw === 'owner' ? 'Owner'
      : raw === 'platform_admin' ? 'Platform Admin'
      : raw === 'admin' ? 'Admin'
      : (u.isDemo ? 'Demo' : 'Owner');
    return { name: `${name} (${role})`, email };
  }

  // Audit-log an action performed by the current request's user.
  // Never throws: an audit failure must not fail the action itself.
  async logReq(req, action, details, entityType = '', entityId = '') {
    try {
      const a = this.actorFromReq(req);
      await this.addLog(action, details, a.name, a.email, entityType, entityId);
    } catch (e) {
      console.warn('[Audit] log failed:', e.message);
    }
  }

  // Audit-log into a SPECIFIC tenant's log, for events that happen outside a
  // tenant-scoped request: logins (no JWT exists yet) and platform-admin
  // actions (the admin's JWT belongs to no bakery). Written with an explicit
  // tenantId via Prisma directly, mirroring addLog's field shape.
  async addLogForTenant(tenantId, action, details, employeeName = '', employeeEmail = '', entityType = '', entityId = '') {
    try {
      if (!tenantId) return;
      await this.prisma.auditLog.create({
        data: {
          id: `log-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          tenantId,
          timestamp: Date.now(),
          date: new Date().toLocaleDateString('en-IN'),
          time: new Date().toLocaleTimeString('en-IN'),
          employeeName,
          employeeEmail,
          action,
          details: details || '',
          entityType,
          entityId,
        }
      });
    } catch (e) {
      console.warn('[Audit] tenant log failed:', e.message);
    }
  }

  // Seed a newly activated bakery's default settings — the labour and
  // overhead shapes the frontend expects (DEFAULT_LABOUR /
  // DEFAULT_OVERHEAD in frontend/js/app.js). THE single source: called
  // by self-serve activation (routes/auth.js request-access) and by the
  // admin approve path (routes/admin.js), so both flows start a bakery
  // identically.
  async seedTenantDefaults(tenantId) {
    await this.prisma.setting.create({
      data: {
        key: 'labour',
        tenantId,
        value: {
          roles: [
            { role: 'Baker', staffCount: 2, monthlySalary: 30000 },
            { role: 'Cake Decorator', staffCount: 1, monthlySalary: 35000 },
            { role: 'Production Helper', staffCount: 2, monthlySalary: 18000 }
          ],
          workingDays: 26,
          workingHours: 8,
          productiveTimePct: 75
        }
      }
    });
    await this.prisma.setting.create({
      data: {
        key: 'overhead',
        tenantId,
        value: {
          roles: [
            { role: 'Cashier & Sales', staffCount: 1, monthlySalary: 18000 },
            { role: 'Delivery Partner', staffCount: 1, monthlySalary: 15000 }
          ],
          occupancy: { rent: 15000, society: 1000, other: 0 },
          utilities: { electricity: 3000, gas: 1500, water: 500, fuel: 500, other: 0 },
          admin: { internetPhone: 800, software: 1200, professional: 1000, insurance: 500, other: 0 },
          marketing: { promo: 1500, commission: 2000, other: 0 },
          delivery: { fuel: 1000, thirdParty: 1500, other: 0 },
          maintenance: { repairs: 1000, cleaning: 1000, misc: 500 }
        }
      }
    });
  }
}

module.exports = new SheetsClient();
