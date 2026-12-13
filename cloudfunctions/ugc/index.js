/**
 * 云函数：ugc —— 用户共建（投稿 / 机审 / 人工审核 / 迁移）的唯一后端入口
 *
 * 为什么是一个云函数而不是五六个：
 *   它们共享同一套「身份 → 权限 → 校验 → 机审 → 落库」管线。
 *   拆成多个函数会把鉴权和审核规则复制多份，改一处漏一处；
 *   一个函数 + 一张 action 路由表，部署一次就够，课设/小团队维护成本最低。
 *
 * 路由（action）：
 *   whoami          谁在调用、是不是管理员
 *   shops           已通过审核的店铺列表（投稿页第 1 步用）
 *   submitShop      提交店铺（文本机审 → pending）
 *   submitDish      提交菜品（文本 + 图片机审 → pending）
 *   mySubmissions   我的投稿（按 OPENID 过滤，不信任客户端参数）
 *   pendingList     待审列表（管理员）
 *   review          通过 / 驳回（管理员；菜品通过前校验店铺状态）
 *   adminStats      数据量与待审数（管理员页用）
 *   migrate         建 users/shops 集合 + 给旧菜单补 status=approved（管理员）
 *
 * 安全边界（逐条对应合规要求）：
 *   1. 机审只在云函数里调，客户端拿不到任何密钥。
 *   2. 所有写操作以 OPENID 作为 owner，不采信客户端传的身份。
 *   3. 任何机审失败 → manual → 仍然 pending，上线必须人审。
 *   4. 审核动作二次鉴权；非管理员即使拿到接口名也调不动。
 */

const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const rules = require('./lib/rules');
const validate = require('./lib/validate');
const audit = require('./lib/audit');
const repo = require('./lib/repo');

// 环境变量（云开发控制台 → 云函数 → ugc → 配置 → 环境变量）
const ADMIN_LIST = rules.parseAdminList(process.env.ADMIN_OPENIDS);
const DAILY_LIMIT = Number(process.env.UGC_DAILY_LIMIT) || rules.DAILY_LIMIT;

function ok(data) {
  return Object.assign({ ok: true }, data || {});
}

function fail(code, message, field) {
  return { ok: false, code, message, field: field || '' };
}

function logOpenid(openid) {
  // 日志里不写全量 openid（云函数日志管理员可见，但仍按最小必要原则）
  return openid ? `***${openid.slice(-6)}` : '(none)';
}

// ─────────────────────────────────────────────── 提交：店铺

async function submitShop(actor, event) {
  const v = validate.validateShop(event && event.shop);
  if (!v.ok) return fail('BAD_REQUEST', v.message, v.field);

  const recent = await repo.countRecent(actor.openid);
  if (rules.rateLimitExceeded(recent, DAILY_LIMIT)) {
    return fail('RATE_LIMITED', `24 小时内最多提交 ${DAILY_LIMIT} 条，休息一下再来`);
  }

  if (await repo.hasShopByName(actor.openid, v.value.shop_name)) {
    return fail('DUPLICATE', '你已经提交过同名店铺，等审核结果就行');
  }

  // 文本机审：店名 + 地址。scene=1（资料）
  const text = await audit.textCheck(
    `${v.value.shop_name}\n${v.value.address}`,
    actor.openid,
    rules.SCENE_PROFILE
  );
  const combined = rules.combineVerdicts([text.verdict]);
  if (combined.risky) {
    return fail('CONTENT_RISKY', '店铺名称或地址包含违规内容，请修改后重试');
  }

  const shop = await repo.addShop(actor.openid, v.value, {
    text: text.verdict,
    label: text.label || '',
    needManual: combined.manual,
    at: new Date(),
  });

  return ok({
    shop,
    status: rules.STATUS.PENDING,
    // 机审结论为 manual 时提示前端：不影响提交，但审核员会重点看
    needManual: combined.manual,
  });
}

// ─────────────────────────────────────────────── 提交：菜品

async function submitDish(actor, event) {
  const v = validate.validateDish(event && event.dish);
  if (!v.ok) return fail('BAD_REQUEST', v.message, v.field);

  const shop = await repo.findShop(v.value.shop_id);
  if (!shop) {
    return fail('NOT_FOUND', '店铺信息不存在，请回到第 1 步重新选择');
  }
  // 只能往「已通过的店」或「自己还在待审的店」里加菜：
  // 后者允许用户先建店再上菜，审核时先审店再审菜，不用等一天。
  // 已驳回的店不能再加菜 —— 否则会堆出一批永远无法通过的 pending 菜品。
  const usable = shop.status === rules.STATUS.APPROVED
    || (shop.status === rules.STATUS.PENDING && shop.owner_openid === actor.openid);
  if (!usable) {
    return fail('SHOP_NOT_AVAILABLE', '这个店铺还在审核中（或已被驳回），暂时不能给它加菜');
  }

  const recent = await repo.countRecent(actor.openid);
  if (rules.rateLimitExceeded(recent, DAILY_LIMIT)) {
    return fail('RATE_LIMITED', `24 小时内最多提交 ${DAILY_LIMIT} 条，休息一下再来`);
  }

  if (await repo.hasDishByName(actor.openid, v.value.shop_id, v.value.dish_name)) {
    return fail('DUPLICATE', '这家店你已经提交过同名菜品，等审核结果就行');
  }

  // —— 文本机审：菜名/标签（资料场景）+ 备注（评论场景）——
  const tagText = v.value.flavor_tags.concat(v.value.eat_tags).join(' ');
  const nameCheck = await audit.textCheck(
    `${v.value.dish_name}\n${tagText}`,
    actor.openid,
    rules.SCENE_PROFILE
  );
  const noteCheck = v.value.note
    ? await audit.textCheck(v.value.note, actor.openid, rules.SCENE_COMMENT)
    : { verdict: 'pass' };

  const textVerdict = rules.combineVerdicts([nameCheck.verdict, noteCheck.verdict]);
  if (textVerdict.risky) {
    await audit.deleteFiles(v.value.image_urls);
    return fail('CONTENT_RISKY', '菜品名称、标签或备注包含违规内容，请修改后重试');
  }

  // —— 图片机审：逐张（串行，避免并发打爆接口配额）——
  const imageResults = [];
  for (const fileID of v.value.image_urls) {
    imageResults.push(await audit.imageCheck(fileID));
  }
  const imageVerdict = rules.combineVerdicts(imageResults.map((x) => x.verdict));
  if (imageVerdict.risky) {
    // 违规图不能留在云存储里
    await audit.deleteFiles(v.value.image_urls);
    return fail('CONTENT_RISKY', '图片未通过安全检测，请换一张再试');
  }

  const dish = await repo.addDish(actor.openid, v.value, shop, {
    text: nameCheck.verdict,
    textNote: noteCheck.verdict,
    img: imageResults.map((x) => x.verdict),
    needManual: textVerdict.manual || imageVerdict.manual,
    at: new Date(),
  });

  return ok({
    dish,
    status: rules.STATUS.PENDING,
    needManual: textVerdict.manual || imageVerdict.manual,
    audit: {
      text: nameCheck.verdict,
      note: noteCheck.verdict,
      img: imageResults.map((x) => x.verdict),
    },
  });
}

// ─────────────────────────────────────────────── 审核

async function review(actor, event) {
  const v = validate.validateReview(event);
  if (!v.ok) return fail('BAD_REQUEST', v.message, v.field);

  const doc = await repo.getDoc(v.value.collection, v.value.id);
  if (!doc) return fail('NOT_FOUND', '这条记录不存在，可能已被删除');

  const transition = rules.nextReviewState(doc.status || rules.STATUS.PENDING, v.value.decision);
  if (!transition.ok) return fail(transition.code, transition.message);

  // 菜品通过前必须确认店铺已通过：否则会推出「店没上线、菜在列表」的脏数据
  if (v.value.collection === 'dishes' && v.value.decision === rules.STATUS.APPROVED) {
    const shop = await repo.findShop(doc.shop_id);
    if (!shop || !rules.canApproveDish(shop.status)) {
      return fail('SHOP_NOT_APPROVED', '所属店铺还没通过审核，先通过店铺再通过菜品');
    }
  }

  const result = await repo.applyReview({
    collection: v.value.collection,
    id: v.value.id,
    decision: v.value.decision,
    reason: v.value.reason,
    reviewer: actor.openid,
  });

  return ok(result);
}

// ─────────────────────────────────────────────── 路由

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const openid = wxContext && wxContext.OPENID;
  const action = String((event && event.action) || '');

  if (!openid) {
    return fail('NO_OPENID', '拿不到微信身份，请在开发者工具或真机里调用');
  }

  try {
    const user = await repo.ensureUser(openid, event && event.profile);
    const actor = {
      openid,
      user,
      isAdmin: rules.isAdmin(openid, user, ADMIN_LIST),
    };
    console.log('[ugc]', action, logOpenid(openid), actor.isAdmin ? 'admin' : 'user');

    switch (action) {
      case 'whoami':
        return ok({
          openid,
          isAdmin: actor.isAdmin,
          role: (user && user.role) || 'user',
          nickname: (user && user.nickname) || '',
        });

      case 'shops':
        return ok({ shops: await repo.listApprovedShops() });

      case 'submitShop':
        return await submitShop(actor, event);

      case 'submitDish':
        return await submitDish(actor, event);

      case 'mySubmissions': {
        const mine = await repo.listMine(openid);
        return ok({
          openid,
          isAdmin: actor.isAdmin,
          dishes: mine.dishes,
          shops: mine.shops,
        });
      }

      case 'pendingList': {
        if (!actor.isAdmin) return fail('NOT_ADMIN', '需要管理员权限（见 docs/13 第 9 节）');
        const pending = await repo.listPending();
        return ok({
          openid,
          shops: pending.shops,
          dishes: pending.dishes,
        });
      }

      case 'review': {
        if (!actor.isAdmin) return fail('NOT_ADMIN', '需要管理员权限');
        return await review(actor, event);
      }

      case 'adminStats': {
        const stats = await repo.stats();
        return ok({
          openid,
          isAdmin: actor.isAdmin,
          counts: stats.counts,
          pendingShops: stats.pendingShops,
          pendingDishes: stats.pendingDishes,
        });
      }

      case 'migrate': {
        if (!actor.isAdmin) return fail('NOT_ADMIN', '迁移是管理员操作');
        const result = await repo.migrate();
        return ok(result);
      }

      default:
        return fail('UNKNOWN_ACTION', '未知操作：' + (action || '(空)'));
    }
  } catch (err) {
    console.error('[ugc] 执行失败', action, err);
    return fail('INTERNAL', '服务暂时不可用，请稍后再试');
  }
};
