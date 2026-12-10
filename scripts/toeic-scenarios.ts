/**
 * Unified Pure-Chinese Scenario Taxonomy for Lumina Translate's TOEIC Wordbook (`preset-toeic`).
 * Maps all ~6,421 TOEIC words cleanly into 13 ETS-aligned Chinese business & workplace scenarios.
 */

export const TOEIC_SCENARIOS = [
  '日常办公与沟通',
  '人事招聘与薪酬',
  '财务会计与税务',
  '市场营销与销售',
  '合同谈判与法务',
  '企业战略与项目',
  '采购物流与供应链',
  '生产制造与品控',
  '信息技术与科技',
  '商务差旅与交通',
  '餐饮招待与会展',
  '健康医疗与生活',
  '职场通用高频词',
] as const;

export type ToeicScenario = (typeof TOEIC_SCENARIOS)[number];

export const TOEIC_SCENARIO_ORDER: Record<ToeicScenario, number> = {
  日常办公与沟通: 1,
  人事招聘与薪酬: 2,
  财务会计与税务: 3,
  市场营销与销售: 4,
  合同谈判与法务: 5,
  企业战略与项目: 6,
  采购物流与供应链: 7,
  生产制造与品控: 8,
  信息技术与科技: 9,
  商务差旅与交通: 10,
  餐饮招待与会展: 11,
  健康医疗与生活: 12,
  职场通用高频词: 13,
};

/** Exact mapping for legacy English Barron's 600 chapters & seed Chinese chapters */
const EXACT_LEGACY_CHAPTER_MAP: Record<string, ToeicScenario> = {
  // 日常办公与沟通
  'Office Procedures': '日常办公与沟通',
  Correspondence: '日常办公与沟通',
  'Board Meeting & Committees': '日常办公与沟通',
  Conference: '日常办公与沟通',
  办公沟通: '日常办公与沟通',

  // 人事招聘与薪酬
  'Job Ads & Recruitment': '人事招聘与薪酬',
  'Apply and Interviewing': '人事招聘与薪酬',
  'Hiring and Training': '人事招聘与薪酬',
  'Salaries & Benefits': '人事招聘与薪酬',
  'Promotions, Pensions & Award': '人事招聘与薪酬',

  // 财务会计与税务
  Accounting: '财务会计与税务',
  Banking: '财务会计与税务',
  'Financial Statements': '财务会计与税务',
  Investment: '财务会计与税务',
  Taxes: '财务会计与税务',
  Invoice: '财务会计与税务',
  财务与审计: '财务会计与税务',

  // 市场营销与销售
  Marketing: '市场营销与销售',
  Media: '市场营销与销售',
  Shopping: '市场营销与销售',
  Warranties: '市场营销与销售',

  // 合同谈判与法务
  Contracts: '合同谈判与法务',
  'Renting and Leasing': '合同谈判与法务',
  'Property & Departments': '合同谈判与法务',
  法务与合规: '合同谈判与法务',
  商务谈判: '合同谈判与法务',

  // 企业战略与项目
  'Business Planning': '企业战略与项目',
  项目与绩效: '企业战略与项目',

  // 采购物流与供应链
  'Ordering Supplies': '采购物流与供应链',
  Inventory: '采购物流与供应链',
  Shipping: '采购物流与供应链',
  采购与供应链: '采购物流与供应链',

  // 生产制造与品控
  'Product Development': '生产制造与品控',
  'Quality Control': '生产制造与品控',
  Electronics: '生产制造与品控',

  // 信息技术与科技
  'Office Technology': '信息技术与科技',
  'Computers and the Internet': '信息技术与科技',

  // 商务差旅与交通
  Airlines: '商务差旅与交通',
  Hotels: '商务差旅与交通',
  'Car Rentals': '商务差旅与交通',
  Trains: '商务差旅与交通',
  'General Travel': '商务差旅与交通',

  // 餐饮招待与会展
  'Eating Out': '餐饮招待与会展',
  'Ordering Lunch': '餐饮招待与会展',
  'Selecting A Restaurant': '餐饮招待与会展',
  'Cooking As A Career': '餐饮招待与会展',
  Events: '餐饮招待与会展',
  Movies: '餐饮招待与会展',
  Museums: '餐饮招待与会展',
  Music: '餐饮招待与会展',
  Theater: '餐饮招待与会展',

  // 健康医疗与生活
  Health: '健康医疗与生活',
  Hospitals: '健康医疗与生活',
  "Doctor's Office": '健康医疗与生活',
  "Dentist's Office": '健康医疗与生活',
  Pharmacy: '健康医疗与生活',
};

interface ScenarioRule {
  scenario: Exclude<ToeicScenario, '职场通用高频词'>;
  wordPatterns: RegExp[];
  zhPatterns: RegExp[];
  enDefPatterns: RegExp[];
}

const SCENARIO_RULES: ScenarioRule[] = [
  {
    scenario: '财务会计与税务',
    wordPatterns: [
      /^(account|audit|budget|tax|invoic|receipt|ledger|balance|bank|loan|credit|debit|financ|fiscal|asset|liabilit|equit|dividend|stock|sharehold|bond|fund|invest|mortgag|interest|reimburs|expense|revenue|profit|margin|loss|deficit|surplus|cash|currenc|exchang|tariff|subsid|grant|payroll|amortiz|depreciat|insolv|bankrupt|liquidi|valuat|broker|capital|treasur|econom|inflat|recess|monetar|bill|pay|fee|cost|price|cheque|check|deposit|withdraw|overdraft|remit|voucher|deduct|exempt|accru|arrears|collateral|creditworth|endow|escrow|fiduciary|forex|hedge|instalment|installment|overhead|pension|portfolio|principal|quarter|rebate|refund|royalt|solvenc|statement|stipend|surcharg|teller|turnover|underwrit|yield)/i,
    ],
    zhPatterns: [
      /财务|会计|审计|预算|税务|税收|发票|收据|账簿|账单|银行|贷款|信贷|借记|资产|负债|股息|红利|股票|股东|债券|基金|投资|抵押|报销|开支|支出|费用|营收|利润|亏损|赤字|盈余|现金|货币|汇率|关税|补贴|折旧|破产|资本|经济|通胀|汇款|退款|回扣|折扣|付款|支付|利息|存款|取款|金融|证券|资金|财报|成本|报价|估价|结算|出纳/,
    ],
    enDefPatterns: [
      /\b(accounting|audit|budget|tax|invoice|receipt|bank|loan|credit|financial|fiscal|asset|dividend|stock|shareholder|investment|mortgage|reimburse|expense|revenue|profit|currency|monetary|bankruptcy|ledger|payroll|equity|bond|interest rate|fund|capital)\b/i,
    ],
  },
  {
    scenario: '人事招聘与薪酬',
    wordPatterns: [
      /^(hir|recruit|employ|staff|personnel|candidat|applicant|resume|cv|interview|salari|salary|wage|bonus|compensat|benefit|promot|demot|retir|resign|dismiss|terminat|layoff|fire|train|mentor|intern|apprentice|probation|overtime|shift|vacanc|position|post|career|profession|vocation|occupation|workforce|labor|labour|union|strike|colleague|coworker|subordinate|supervisor|manager|director|executive|ceo|cfo|hr|human|talent|skill|qualif|credential|certif|referee|reference|apprais|evaluat|morale|absentee|payroll|severance|tenure|headhunt|onboard|freelanc|contractor|commiss|incentive|perk|welfare|leave|maternity|sabbatical)/i,
    ],
    zhPatterns: [
      /招聘|招募|雇佣|雇用|员工|职员|人事|求职|简历|面试|薪水|薪资|工资|奖金|薪酬|福利|晋升|升职|降职|退休|辞职|解雇|裁员|培训|实习|学徒|试用期|加班|轮班|空缺|职位|岗位|职业|生涯|劳动力|工会|罢工|同事|下属|主管|经理|总监|高管|人才|资历|资质|绩效考核|考评|士气|旷工|遣散|猎头|入职|兼职|全职|津贴|休假|年假|病假|离职|录用|聘用/,
    ],
    enDefPatterns: [
      /\b(recruit|hiring|employee|employer|staff|personnel|candidate|applicant|resume|interview|salary|wage|bonus|compensation|promotion|retire|resign|dismiss|layoff|training|intern|probation|vacancy|career|occupation|workforce|colleague|supervisor|human resources|appraisal|severance|payroll)\b/i,
    ],
  },
  {
    scenario: '合同谈判与法务',
    wordPatterns: [
      /^(contract|agree|negotiat|bargain|clause|term|stipulat|provis|covenant|legal|law|lawsuit|litigat|su[ei]|attorney|lawyer|counsel|court|judge|jury|verdict|arbitrat|mediat|settl|disput|breach|violat|infring|comply|compliance|regulat|statut|ordinanc|licens|permit|patent|copyright|trademark|intellectual|liable|indemnit|waiv|disclaim|bind|enforce|obligat|warrant|guarante|leas|rent|tenant|landlord|evict|property|realty|estate|deed|title|notar|affidavit|subpoena|witness|testif|fraud|bribe|corrupt|ethic|antitrust|monopol|sanction|penalt|fine|confidential|nda|non-disclosure|disclos|privac|ratif|amend|rescind|revok|terminat|signatur|counterpart|jurisdict|alleg|claimant|plaintiff|defendant)/i,
    ],
    zhPatterns: [
      /合同|契约|协议|谈判|协商|磋商|条款|条文|法律|法规|诉讼|起诉|律师|法院|法庭|法官|裁决|仲裁|调解|纠纷|争议|违约|违法|侵权|合规|遵守|监管|条例|许可|执照|专利|版权|著作权|商标|知识产权|责任|赔偿|豁免|免责|约束力|强制执行|义务|担保|租赁|租约|房东|租户|物业|房产|不动产|地产|公证|证人|欺诈|贿赂|腐败|伦理|反垄断|制裁|罚款|保密|隐私|批准|修订|撤销|签字|签署|管辖权|原告|被告|合法|非法|法定/,
    ],
    enDefPatterns: [
      /\b(contract|agreement|negotiate|clause|legal|lawsuit|litigation|attorney|lawyer|court|arbitration|mediation|dispute|breach|compliance|regulation|statute|license|patent|copyright|trademark|liability|indemnity|lease|tenant|landlord|property|real estate|fraud|penalty|confidential|amendment|jurisdiction)\b/i,
    ],
  },
  {
    scenario: '市场营销与销售',
    wordPatterns: [
      /^(market|advertis|ad\b|ads\b|brand|campaign|promot|publicit|pr\b|slogan|logo|brochure|flyer|leaflet|pamphlet|catalog|catalogue|billboard|commercial|sponsor|endorse|media|press|journal|magazin|newspaper|broadcast|publish|edit|subscrib|audience|viewer|reader|consumer|customer|client|buyer|shopper|retail|wholesal|merchandis|store|shop|mall|boutique|outlet|counter|aisle|checkout|cashier|sale|sell|sold|deal|bargain|discount|coupon|voucher|clearance|pric|markup|demand|supply|competit|rival|niche|segment|demograph|survey|poll|feedback|review|rating|loyalt|reputat|pitch|prospect|lead|quota|commission|warrant|refund|exchang|display|showcase|launch|rollout|trend|viral)/i,
    ],
    zhPatterns: [
      /市场|营销|广告|品牌|宣传|推广|促销|公关|标语|徽标|手册|传单|目录|广告牌|赞助|代言|媒体|新闻|报纸|杂志|广播|出版|订阅|受众|观众|读者|消费者|顾客|客户|买家|零售|批发|商品|商店|商场|门店|专柜|收银|销售|出售|折扣|优惠券|清仓|定价|价格|需求|竞争对手|细分市场|问卷|调研|口碑|声誉|推销|保修|退换|陈列|新品|发布|潮流|畅销|销量|门店|卖场/,
    ],
    enDefPatterns: [
      /\b(marketing|advertising|brand|campaign|promotion|publicity|brochure|catalog|sponsor|media|press|magazine|newspaper|broadcast|publish|consumer|customer|client|retail|wholesale|merchandise|store|shop|discount|coupon|pricing|competitor|survey|sales|warranty|merchandising)\b/i,
    ],
  },
  {
    scenario: '采购物流与供应链',
    wordPatterns: [
      /^(procur|purchas|order|suppli|supplier|vendor|sourc|tender|bid|quotat|rfq|rfp|requisit|inventor|stock|warehous|depot|storage|storeroom|shelf|pallet|crate|carton|box|packag|wrap|label|barcod|ship|shipment|freight|cargo|haul|courier|parcel|postage|mail|deliver|dispatch|consign|customs|duty|import|export|tariff|port|harbor|harbour|dock|container|vessel|truck|van|fleet|transit|route|track|logisti|distribut|chain|fulfill|backorder|shortage|surplus|replenish|restock|bulk|batch|lot|weigh|load|unload|forklift|inward|outward|manifest|waybill|lading)/i,
    ],
    zhPatterns: [
      /采购|订购|订单|订货|供应|供应商|供货|招标|投标|报价单|库存|存货|盘点|仓库|仓储|货架|托盘|装箱|包装|打包|标签|条形码|运送|运输|货运|货物|快递|包裹|邮寄|配送|发货|送货|托运|海关|报关|进口|出口|港口|码头|集装箱|货车|车队|转运|物流|分销|供应链|缺货|补货|大宗|批量|装卸|叉车|提单|运单|收货|验货|进货/,
    ],
    enDefPatterns: [
      /\b(procurement|purchase order|supplier|vendor|inventory|warehouse|storage|packaging|shipping|freight|cargo|courier|parcel|delivery|dispatch|customs|import|export|port|container|logistics|distribution|supply chain|restock|shipment|bulk|consignment)\b/i,
    ],
  },
  {
    scenario: '生产制造与品控',
    wordPatterns: [
      /^(manufactur|fabricat|produc|factor|plant|mill|workshop|assembl|line|machin|equip|apparatus|device|tool|instrument|gear|engine|motor|generator|turbine|pump|valve|pipe|wire|cable|circuit|semiconductor|chip|battery|sensor|robot|automat|mechanic|technic|engineer|architect|blueprint|prototype|design|develop|invent|innovat|patent|materi|raw|steel|iron|metal|alloy|plastic|rubber|glass|ceramic|textile|fabric|chemical|fuel|energy|power|electr|solar|nuclear|construct|build|renovat|install|repair|mainten|overhaul|inspect|qualit|defect|flaw|fault|malfunction|breakdown|calibrat|toleranc|specif|standard|iso|certif|safe|hazard|toxic|waste|recycl|pollut|emission|sustainab|output|yield|capacit|efficien|downtime)/i,
    ],
    zhPatterns: [
      /制造|生产|工厂|厂房|车间|装配|流水线|机器|机械|设备|仪器|工具|装置|引擎|发动机|马达|涡轮|泵|阀门|管道|电线|电缆|电路|半导体|芯片|电池|传感器|机器人|工程|工程师|蓝图|原型|研发|发明|创新|原料|材料|钢铁|金属|合金|塑料|橡胶|玻璃|纺织|化工|燃料|能源|电力|电子|施工|建造|翻修|安装|维修|保养|维护|检修|质检|品质|质量|缺陷|瑕疵|故障|失灵|校准|规格|工艺|产能|产量|安全|危险|废料|回收|污染|排放|环保/,
    ],
    enDefPatterns: [
      /\b(manufacture|factory|plant|assembly|machine|equipment|apparatus|engine|motor|circuit|semiconductor|electronic|engineering|prototype|blueprint|raw material|metal|steel|plastic|chemical|construction|repair|maintenance|inspection|quality control|defect|flaw|malfunction|specification|safety|industrial)\b/i,
    ],
  },
  {
    scenario: '信息技术与科技',
    wordPatterns: [
      /^(comput|laptop|desktop|tablet|server|mainframe|hardware|software|program|code|cod|script|algorithm|app|applicat|system|os\b|databas|sql|data|cloud|network|internet|web|website|portal|browser|url|domain|host|wifi|wireless|broadband|bandwidth|router|modem|firewall|cyber|hack|virus|malware|encrypt|decrypt|password|login|logout|authenticat|backup|restor|sync|upload|download|install|uninstall|upgrad|updat|patch|bug|glitch|crash|reboot|restart|troubleshoot|debug|interface|ui\b|ux\b|menu|icon|cursor|click|scroll|keyboard|mouse|monitor|screen|display|printer|scanner|copier|fax|projector|usb|drive|disk|memory|ram|storage|digital|virtual|ai\b|automat|tech|it\b|telecom|smartphone|mobile|gadget|pixel|file|folder|format|pdf|spreadsheet|slide|template)/i,
    ],
    zhPatterns: [
      /电脑|计算机|笔记本|服务器|硬件|软件|程序|代码|编程|算法|应用|系统|数据库|数据|云端|网络|互联网|网页|网站|浏览器|域名|无线|宽带|带宽|路由器|防火墙|黑客|病毒|加密|解密|密码|登录|备份|同步|上传|下载|升级|补丁|漏洞|崩溃|重启|排障|调试|界面|菜单|图标|光标|键盘|鼠标|显示器|屏幕|打印机|扫描仪|复印机|传真|投影仪|硬盘|内存|数码|数字|虚拟|科技|技术|智能手机|移动设备|文件|文件夹|电子表格|幻灯片|模板|信息技术|在线|离线/,
    ],
    enDefPatterns: [
      /\b(computer|laptop|server|hardware|software|program|algorithm|database|cloud|network|internet|website|browser|wireless|bandwidth|firewall|cyber|virus|encrypt|password|backup|upload|download|upgrade|software bug|interface|keyboard|monitor|printer|scanner|copier|digital|virtual|technology|smartphone|spreadsheet)\b/i,
    ],
  },
  {
    scenario: '商务差旅与交通',
    wordPatterns: [
      /^(airlin|airport|flight|fly|flew|plane|aircraft|jet|pilot|crew|cabin|cockpit|runway|terminal|gate|board|boarding|takeoff|land|layover|stopover|delay|cancel|baggage|luggage|suitcase|carry-on|customs|passport|visa|immigrat|itinerar|trip|journey|voyage|tour|travel|excursion|commut|hotel|motel|inn|resort|hostel|lodge|suite|lobby|concierge|reception|check-in|check-out|reserv|book|vacanc|accommodat|guest|stay|room|train|rail|railway|subway|metro|tram|station|platform|track|coach|carriage|express|bus|shuttle|taxi|cab|ferry|cruise|ship|boat|harbor|car|vehicle|auto|rental|drive|driver|highway|freeway|motorway|road|street|avenue|lane|intersection|traffic|jam|congestion|detour|toll|park|parking|garage|fuel|gas|petrol|tire|tyre|brake|seatbelt|fare|ticket|pass|map|compass|navigat|destinat|depart|arriv)/i,
    ],
    zhPatterns: [
      /航空|机场|航班|飞机|飞行|机舱|航站楼|登机|起飞|降落|转机|延误|行李|手提箱|护照|签证|入境|行程|旅程|旅行|出差|差旅|通勤|酒店|宾馆|旅馆|度假村|套房|大堂|前台|入住|退房|预订|预定|住宿|火车|铁路|地铁|轻轨|车站|站台|车厢|公交|班车|接驳车|出租车|渡轮|游轮|汽车|车辆|租车|驾驶|司机|公路|高速公路|街道|路口|交通|拥堵|绕行|过路费|停车|停车场|车库|加油|轮胎|刹车|票价|车票|机票|导航|目的地|出发|抵达|到达|乘客|旅客/,
    ],
    enDefPatterns: [
      /\b(airline|airport|flight|aircraft|pilot|boarding|baggage|luggage|passport|visa|itinerary|travel|commute|hotel|motel|resort|suite|concierge|reservation|accommodation|train|railway|subway|station|platform|shuttle|taxi|ferry|car rental|highway|traffic|parking|fare|ticket|destination|departure|arrival|passenger)\b/i,
    ],
  },
  {
    scenario: '餐饮招待与会展',
    wordPatterns: [
      /^(restaur|cafe|cafeteria|bistro|diner|bar|pub|lounge|bakery|menu|dish|meal|breakfast|lunch|dinner|supper|brunch|buffet|banquet|feast|cater|chef|cook|culinar|kitchen|recipe|ingredient|spice|flavor|flavour|taste|delicious|appetiz|entree|main course|dessert|beverage|drink|coffee|tea|wine|beer|cocktail|juice|water|waiter|waitress|server|tip|gratuity|bill|check|reserv|table|seat|takeout|takeaway|food|meat|beef|pork|chicken|fish|seafood|vegetable|fruit|salad|soup|bread|pasta|rice|cheese|cake|chocolate|eat|dine|host|entertain|hospit|event|gala|ceremon|reception|party|celebrat|anniversar|festival|concert|music|orchestra|symphon|opera|band|song|singer|theater|theatre|stage|play|drama|actor|actress|film|movie|cinema|screen|museum|gallery|exhibit|exhibition|expo|fair|art|painting|sculptur|photograph|ticket|box office|seat|venue|hall|auditorium|stadium|arena|perform|show|applaus|curtain|rehears)/i,
    ],
    zhPatterns: [
      /餐厅|饭店|餐馆|咖啡馆|食堂|酒吧|面包店|菜单|菜肴|餐食|早餐|午餐|晚餐|自助餐|宴会|宴请|餐饮|承办|厨师|烹饪|厨房|食谱|食材|香料|风味|口味|美味|开胃菜|主菜|甜点|饮料|饮品|咖啡|茶|葡萄酒|啤酒|鸡尾酒|果汁|服务员|小费|点餐|外卖|食物|食品|牛肉|猪肉|鸡肉|海鲜|蔬菜|水果|沙拉|汤|面包|奶酪|蛋糕|用餐|就餐|招待|款待|活动|盛会|典礼|仪式|招待会|派对|庆典|周年|节日|音乐会|交响乐|歌剧|乐队|歌手|剧院|剧场|舞台|戏剧|演员|电影|影院|博物馆|美术馆|画廊|展览|展会|博览会|艺术|绘画|雕塑|摄影|门票|售票处|场馆|礼堂|体育场|演出|表演|彩排|观众席/,
    ],
    enDefPatterns: [
      /\b(restaurant|cafe|cafeteria|menu|meal|breakfast|lunch|dinner|buffet|banquet|catering|chef|cooking|culinary|kitchen|recipe|ingredient|beverage|coffee|wine|waiter|dine|hospitality|ceremony|reception|festival|concert|music|orchestra|opera|theater|theatre|drama|movie|cinema|museum|gallery|exhibition|expo|venue|auditorium|performance)\b/i,
    ],
  },
  {
    scenario: '健康医疗与生活',
    wordPatterns: [
      /^(health|medic|hospital|clinic|ward|emergenc|ambulanc|doctor|physician|surgeon|nurse|dentist|dental|tooth|teeth|pharmac|chemist|drug|pill|tablet|capsule|prescript|dosage|vaccin|inject|shot|sympt|diagnos|treat|therap|surger|operat|recover|heal|cure|diseas|ill|sick|fever|cold|flu|cough|pain|ache|injur|wound|fractur|allergy|infect|virus|bacteria|blood|heart|lung|brain|bone|muscle|skin|eye|ear|checkup|exam|x-ray|scan|insur|premium|deductibl|coverage|policy|patient|wellness|fit|fitness|gym|exercis|diet|nutrit|vitamin|sleep|stress|mental|hygien|sanit|smoke|tobacco|alcohol|weather|climat|forecast|rain|storm|snow|temperature|season|school|universit|colleg|campus|student|teacher|professor|lectur|course|degree|diploma|graduat|scholar|librar|book|study|research|science|family|parent|child|neighbor|communit|charity|volunt|donat|church|park|garden|pet|home|house|apartment|furnitur|appliance|laundry|clean|garbage|trash|utility|water|heating|plumb)/i,
    ],
    zhPatterns: [
      /健康|医疗|医学|医院|诊所|病房|急救|救护车|医生|医师|外科|护士|牙医|牙科|牙齿|药房|药店|药物|药品|药片|处方|剂量|疫苗|注射|症状|诊断|治疗|疗法|手术|康复|痊愈|治愈|疾病|生病|发烧|感冒|流感|咳嗽|疼痛|受伤|伤口|骨折|过敏|感染|细菌|血液|心脏|肺|大脑|骨骼|肌肉|皮肤|体检|医保|保险|保费|理赔|病人|患者|保健|健身|锻炼|饮食|营养|维生素|睡眠|压力|心理|卫生|天气|气候|预报|暴雨|温度|季节|学校|大学|校园|学生|教授|课程|学位|毕业|图书馆|家庭|父母|社区|慈善|志愿|捐赠|公园|花园|公寓|家具|家电|水电|暖气|管道/,
    ],
    enDefPatterns: [
      /\b(health|medical|hospital|clinic|doctor|physician|surgeon|nurse|dentist|pharmacy|prescription|vaccine|symptom|diagnosis|treatment|therapy|surgery|disease|illness|fever|injury|allergy|infection|patient|insurance|fitness|nutrition|weather|climate|university|college|campus|scholarship|library|community|charity|volunteer|apartment|furniture|household)\b/i,
    ],
  },
  {
    scenario: '企业战略与项目',
    wordPatterns: [
      /^(strateg|plan|project|program|initiativ|goal|objectiv|target|mission|vision|milestone|deadlin|timelin|schedul|roadmap|phase|stage|priorit|scope|deliverabl|kpi|metric|benchmark|perform|productivit|efficien|optimiz|streamlin|restructur|reorganiz|merg|acquisit|takeover|joint venture|allianc|partner|subsidiar|affiliat|branch|headquarter|hq\b|corporat|enterpris|firm|compan|organizat|institut|ventur|startup|entrepreneur|found|founder|expand|expans|grow|growth|scale|diversif|downsiz|outsourc|relocat|global|internat|domestic|sector|industr|econom|competitiv|advantag|swot|risk|crisis|contingenc|forecast|project|trend|analys|analyz|assess|evaluat|review|audit|propos|pitch|implement|execut|deploy|launch|rollout|monitor|track|oversee|supervis|coordinat|delegat|allocat|resourc|capabilit|synerg|innovat|transform|reform|moderniz|sustain|governanc|stakehold|board|chairman)/i,
    ],
    zhPatterns: [
      /战略|规划|计划|项目|方案|目标|宗旨|愿景|里程碑|截止|期限|进度|路线图|阶段|优先级|范围|交付|指标|基准|绩效|业绩|效率|生产力|优化|精简|重组|并购|收购|合并|合资|联盟|合伙|子公司|分公司|分支|总部|企业|公司|集团|机构|创业|创立|创始人|扩张|拓展|增长|规模|多元化|缩减|外包|搬迁|全球化|行业|产业|竞争优势|风险|危机|应急|预测|趋势|分析|评估|提案|建议书|实施|执行|部署|监督|协调|委派|分配|资源|协同|变革|改革|治理|利益相关者|董事会|董事长|运营|经营|管理/,
    ],
    enDefPatterns: [
      /\b(strategy|strategic|project|initiative|objective|mission|vision|milestone|deadline|timeline|priority|benchmark|performance|productivity|restructure|merger|acquisition|joint venture|alliance|subsidiary|headquarters|corporate|enterprise|startup|entrepreneur|expansion|outsource|risk management|proposal|implement|execute|delegate|allocate|stakeholder|governance)\b/i,
    ],
  },
  {
    scenario: '日常办公与沟通',
    wordPatterns: [
      /^(offic|desk|chair|cubicl|stationer|paper|pen|folder|binder|clip|stapler|envelope|stamp|letter|memo|memorandum|note|notic|bulletin|announc|circular|newsletter|email|mail|inbox|outbox|attach|forward|reply|respond|correspond|messag|communicat|call|phone|telephon|voicemail|extens|dial|ring|hang up|conferenc|meeting|meet|agenda|minutes|chair|presid|attend|attendee|participant|quorum|vote|ballot|motion|committe|panel|seminar|workshop|symposium|webinar|brief|briefing|present|presentation|speech|talk|address|speaker|lectur|discuss|debat|consult|confer|inform|notify|remind|confirm|cancel|postpon|reschedul|appoint|calendar|diary|itinerar|log|record|file|archiv|document|report|summar|abstract|draft|revis|proofread|edit|sign|stamp|approv|reject|submit|hand in|circulat|distribut|photocop|print|fax|reception|front desk|secretary|assistant|clerk|admin|administrat|clerical|bureaucra|polic|procedur|guideline|manual|handbook|protocol|etiquett|greet|welcom|introduc|apolog|thank|compliment|complain|inquir|request|ask|answer|explain|clarif|elaborat|emphasiz|mention|refer|state|declar|express|convey|persuad|convinc|suggest|recommend|advis)/i,
    ],
    zhPatterns: [
      /办公|办公室|办公桌|隔间|文具|信封|邮票|信件|备忘录|通知|公告|通告|邮件|电子邮件|附件|转发|回复|通信|通讯|消息|沟通|交流|电话|语音信箱|分机|拨打|会议|议程|纪要|出席|参会|与会|投票|委员会|研讨会|讲座|简报|汇报|演示|演讲|发言|讨论|辩论|商讨|商议|告知|提醒|确认|取消|推迟|改期|预约|日程|日历|档案|归档|文档|文件|报告|摘要|草稿|起草|修改|校对|审批|提交|传阅|前台|秘书|助理|文员|行政|程序|流程|指南|手册|礼仪|问候|致歉|道歉|感谢|投诉|抱怨|询问|咨询|请求|解释|澄清|阐述|强调|提及|声明|表达|传达|说服|建议|推荐|劝告/,
    ],
    enDefPatterns: [
      /\b(office|stationery|envelope|letter|memo|memorandum|notice|announcement|email|correspondence|communicate|telephone|voicemail|conference|meeting|agenda|minutes|committee|seminar|workshop|briefing|presentation|speech|discussion|notify|remind|confirm|postpone|reschedule|appointment|calendar|archive|document|report|draft|proofread|secretary|assistant|clerk|administrative|procedure|manual|handbook|etiquette|inquiry|complaint)\b/i,
    ],
  },
];

export function classifyToeicScenario(input: {
  word: string;
  legacyChapter?: string | null;
  translation?: string | null;
  definition?: string | null;
}): ToeicScenario {
  const legacy = String(input.legacyChapter || '').trim();
  if (legacy && EXACT_LEGACY_CHAPTER_MAP[legacy]) {
    return EXACT_LEGACY_CHAPTER_MAP[legacy];
  }
  if ((TOEIC_SCENARIOS as readonly string[]).includes(legacy)) {
    return legacy as ToeicScenario;
  }

  const word = String(input.word || '').trim().toLowerCase();
  const zh = String(input.translation || '');
  const def = String(input.definition || '');

  let bestScenario: ToeicScenario = '职场通用高频词';
  let bestScore = 0;

  for (const rule of SCENARIO_RULES) {
    let score = 0;
    for (const wp of rule.wordPatterns) {
      if (wp.test(word)) {
        score += 5;
        break;
      }
    }
    for (const zp of rule.zhPatterns) {
      const m = zh.match(new RegExp(zp.source, 'g'));
      if (m && m.length > 0) {
        score += Math.min(6, m.length * 3);
      }
    }
    for (const dp of rule.enDefPatterns) {
      const m = def.match(new RegExp(dp.source, 'gi'));
      if (m && m.length > 0) {
        score += Math.min(4, m.length * 2);
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestScenario = rule.scenario;
    }
  }

  // Require clear topical signal (>= 3) so generic words stay cleanly in 职场通用高频词
  return bestScore >= 3 ? bestScenario : '职场通用高频词';
}
