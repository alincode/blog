---
title: "授權檢查該放 Controller 還是 Service？"
pubDatetime: 2026-12-24T20:00:00+08:00
description: "分清楚認證與授權，再依系統有幾個入口決定授權檢查的位置：只有 HTTP 時放 controller，還有 Socket 或排程時放 service。"
tags:
  - "軟體架構"
---

這個主題分成三篇：

1. [Controller 與 Service 的職責](/blog/posts/controller-vs-service/)
2. 授權檢查該放 Controller 還是 Service？（本篇）
3. [授權規則變多時，什麼時候該抽成 Policy？](/blog/posts/authorization-policy/)

我們常常會搞混「認證」和「授權」兩者，所以我們先分開來講。

## 什麼是認證？

**認證**是確認你是誰。例如 JWT Token 是否有效。失敗回 `401 Unauthorized`。

認證跟傳輸協定是綁在一起，所以一律在入口做，以 HTTP 為例就是在 controller 處理。

同樣是驗證一個 token，在不同的入口，就有可能有不一樣的做法：

|              | HTTP           | Socket                    |
| ------------ | -------------- | ------------------------- |
| token 放哪裡 | request header | 連線時的 `handshake.auth` |
| 什麼時候驗   | 每次請求       | 連線時一次                |
| 失敗怎麼回   | 回 `401`       | 拒絕連線                  |

```ts
// HTTP：每次請求都驗證 token
function authenticate(request, response, next) {
  try {
    const token = request.headers.authorization?.replace("Bearer ", "");
    request.user = verifyToken(token);
    next();
  } catch {
    response.status(401).end();
  }
}

// Socket：連線時驗證一次，之後沿用
io.use((socket, next) => {
  try {
    const user = verifyToken(socket.handshake.auth.token);
    socket.data.userId = user.id;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
  }
});
```

兩邊的 `verifyToken` 可以共用，不一樣的是上面這三件事。

## 授權放哪裡

**授權**是確認你能不能做這件事。例如能不能看這筆訂單、能不能取消訂單。失敗回 `403 Forbidden`。

那真的會讓人猶豫的常見的例子，則是：

- **API 存取檢查**：這個 API 能被誰呼叫。例如 `GET /api/orders/{orderId}`，客戶只能查自己的訂單，客服可以查任何人的。
- **業務授權**：這個人能不能做這項業務動作。例如客戶只能查自己的訂單，但客服可以查任何人的訂單。

這兩個例子都要先查出訂單是誰的，規則看起來一樣，一個卻是 API 存取檢查，一個是業務授權，那該在 controller 檢查，還是交給 service？這就是讓人猶豫的地方。

```ts
// 查訂單、取消訂單：本人或客服
const isOwnerOrStaff = user.role === "staff" || order.userId === user.id;
```

同樣的規則，兩種寫法比較一下。

### 寫在 controller

controller 查出訂單，自己判斷，service 只負責執行：

```ts
// GET /api/orders/:orderId
async getOrder(request, response) {
  const order = await this.orderService.getById(request.params.orderId);
  if (!order) return response.status(404).json({ message: "Order not found" });

  const isOwner = order.userId === request.user.id;
  if (request.user.role !== "staff" && !isOwner) {
    return response.status(403).json({ message: "Forbidden" });
  }

  const { id, status } = order;
  return response.status(200).json({ data: { id, status } });
}

// POST /api/orders/:orderId/cancel
async cancelOrder(request, response) {
  const order = await this.orderService.getById(request.params.orderId);
  if (!order) return response.status(404).json({ message: "Order not found" });

  const isOwner = order.userId === request.user.id;
  if (request.user.role !== "staff" && !isOwner) {
    return response.status(403).json({ message: "Forbidden" });
  }

  try {
    await this.orderService.cancel(order.id); // 已出貨時 service 會丟出錯誤
    return response.status(204).end();
  } catch (error) {
    if (error.message === "ORDER_ALREADY_SHIPPED") {
      return response.status(409).json({ message: "Order already shipped" });
    }
    return response.status(500).json({ message: "Internal server error" });
  }
}
```

### 交給 service

controller 只把目前使用者傳進去，規則在 service 裡判斷：

```ts
// controller
const order = await this.orderService.getOrder(orderId, request.user);
await this.orderService.cancelOrder(orderId, request.user);

// orderService
async getOrder(orderId: string, currentUser: User) {
  const order = await this.orderDao.findById(orderId);
  if (!order) throw new Error("ORDER_NOT_FOUND");
  const isOwner = order.userId === currentUser.id;
  if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
  return order;
}

async cancelOrder(orderId: string, currentUser: User) {
  const order = await this.orderDao.findById(orderId);
  if (!order) throw new Error("ORDER_NOT_FOUND");

  const isOwner = order.userId === currentUser.id;
  if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
  if (order.status === "shipped") throw new Error("ORDER_ALREADY_SHIPPED");
  // 取消訂單的流程…
}
```

我的判斷方式是先看：**這個系統有幾個入口？**

## 情境一：只有一個 HTTP 入口

授權放在 controller（或 middleware）就夠了，寫法就是上面的[寫在 controller](#寫在-controller)。

這樣的優點是符合很多框架的慣例（middleware、guard），早早擋下，service 的方法不用多帶 currentUser，只要打開 controller 就看得到誰能呼叫。缺點是未來多增加一個入口，例如 Socket 等，就要記得再檢查一次。

## 情境二：有多個入口

除了 HTTP，還有 Socket、排程等入口時，授權放在 service，規則只寫一次。

以聊天室送訊息為例，兩個入口各自認證（寫法見[上面的範例](#什麼是認證)），授權則由 service 共用：

```ts
// chatService
async sendMessage(roomId: string, userId: string, text: string) {
  const isMember = await this.roomDao.isMember(roomId, userId);
  if (!isMember) throw new Error("FORBIDDEN");
  // 存訊息、廣播給房間
}
```

```ts
// HTTP controller
await chatService.sendMessage(
  request.params.roomId,
  request.user.id,
  request.body.text
);

// Socket gateway
await chatService.sendMessage(roomId, socket.data.userId, text);
```

- 優點：
  - 規則只有一個地方，不會因為少寫某個入口而被繞過
  - 可以直接對 service 做單元測試
- 缺點：
  - service 的方法要多帶「目前使用者」
  - 被拒絕的請求要走到 service 才擋下來

controller 仍然可以先做粗略的角色檢查，但不能只靠它。

另外要注意，Socket 只在連線時驗證的話，token 過期後連線仍然有效，需要另外處理，例如到期就斷線。

## 補充：另一種常見的切法

很多框架是用「判斷時需不需要知道是哪一筆資料」來切：

- **粗粒度**：這個角色能不能呼叫這支 API，在入口擋。
- **細粒度**：這個人能不能動這一筆資料，靠近資料的地方擋。

可以參考 [Spring Security 對 request 層與 method 層的比較](https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html)。

另外，只比對 token 裡的 id 和 URL 的 id 是不夠的。像訂單這種例子，URL 上只有訂單編號，得查出訂單是誰的才能判斷，可以參考 [OWASP 對物件層級授權的說明](https://api-security.owasp.org/editions/2023/en/0xa1-broken-object-level-authorization/)。

## 完整可執行範例

上面的範例是片段。下面這個檔案包含兩種情境的授權和測試，資料庫和外部套件用假的代替，可以直接執行。需要 Node.js 22.12 以上：

```bash
npm init -y
npm pkg set type=module
npm install -D vitest
npx vitest run
```

<details>
<summary>展開 authorization.test.ts</summary>

```ts
import { describe, expect, it, vi } from "vitest";

// ---- 假的 token 驗證與資料（實際專案換成 JWT 套件和資料庫） ----
type User = { id: string; role: "customer" | "staff" };
const tokens: Record<string, User> = {
  "may-token": { id: "1", role: "customer" },
  "staff-token": { id: "2", role: "staff" },
};
function verifyToken(token?: string) {
  const user = tokens[token ?? ""];
  if (!user) throw new Error("INVALID_TOKEN");
  return user;
}

// ---- 情境一：只有 HTTP，授權放 controller ----
type Order = { id: string; userId: string; status: string };

class OrderController {
  constructor(
    private readonly orderService: {
      getById(id: string): Promise<Order | undefined>;
      cancel(id: string): Promise<void>;
    }
  ) {}

  async getOrder(request: any, response: any) {
    const order = await this.orderService.getById(request.params.orderId);
    if (!order) {
      return response.status(404).json({ message: "Order not found" });
    }

    const isOwner = order.userId === request.user.id;
    if (request.user.role !== "staff" && !isOwner) {
      return response.status(403).json({ message: "Forbidden" });
    }

    const { id, status } = order;
    return response.status(200).json({ data: { id, status } });
  }

  async cancelOrder(request: any, response: any) {
    const order = await this.orderService.getById(request.params.orderId);
    if (!order) {
      return response.status(404).json({ message: "Order not found" });
    }

    const isOwner = order.userId === request.user.id;
    if (request.user.role !== "staff" && !isOwner) {
      return response.status(403).json({ message: "Forbidden" });
    }

    try {
      await this.orderService.cancel(order.id);
      return response.status(204).end();
    } catch (error: any) {
      if (error.message === "ORDER_ALREADY_SHIPPED") {
        return response.status(409).json({ message: "Order already shipped" });
      }
      return response.status(500).json({ message: "Internal server error" });
    }
  }
}

// 商業規則：不管誰操作，已出貨的訂單都不能取消
class OrderService {
  constructor(private readonly orders: Order[]) {}

  async getById(id: string) {
    return this.orders.find(order => order.id === id);
  }

  async cancel(id: string) {
    const order = await this.getById(id);
    if (order?.status === "shipped") {
      throw new Error("ORDER_ALREADY_SHIPPED");
    }
  }
}

// ---- 同樣的規則，改放在 service ----
class OrderServiceWithAuth {
  constructor(
    private readonly orderDao: {
      findById(id: string): Promise<Order | undefined>;
    }
  ) {}

  async getOrder(orderId: string, currentUser: User) {
    const order = await this.orderDao.findById(orderId);
    if (!order) throw new Error("ORDER_NOT_FOUND");
    const isOwner = order.userId === currentUser.id;
    if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
    return order;
  }

  async cancelOrder(orderId: string, currentUser: User) {
    const order = await this.orderDao.findById(orderId);
    if (!order) throw new Error("ORDER_NOT_FOUND");

    const isOwner = order.userId === currentUser.id;
    if (currentUser.role !== "staff" && !isOwner) throw new Error("FORBIDDEN");
    if (order.status === "shipped") throw new Error("ORDER_ALREADY_SHIPPED");
    return { ...order, status: "cancelled" };
  }
}

// ---- 情境二：HTTP 和 Socket，認證各自做，授權放 service ----
function authenticate(request: any, response: any, next: () => void) {
  try {
    const token = request.headers.authorization?.replace("Bearer ", "");
    request.user = verifyToken(token);
    next();
  } catch {
    response.status(401).end();
  }
}

function authenticateSocket(socket: any, next: (error?: Error) => void) {
  try {
    const user = verifyToken(socket.handshake.auth.token);
    socket.data.userId = user.id;
    next();
  } catch {
    next(new Error("UNAUTHORIZED"));
  }
}

class ChatService {
  constructor(
    private readonly roomDao: {
      isMember(roomId: string, userId: string): Promise<boolean>;
    }
  ) {}

  async sendMessage(roomId: string, userId: string, text: string) {
    const isMember = await this.roomDao.isMember(roomId, userId);
    if (!isMember) throw new Error("FORBIDDEN");
    return { roomId, userId, text };
  }
}

// ---- 測試 ----
const createMockResponse = () => {
  const response: any = {};
  response.status = vi.fn().mockReturnValue(response);
  response.json = vi.fn().mockReturnValue(response);
  response.end = vi.fn().mockReturnValue(response);
  return response;
};

describe("情境一：授權放 controller", () => {
  const orders: Order[] = [
    { id: "a", userId: "1", status: "paid" },
    { id: "b", userId: "9", status: "paid" },
    { id: "c", userId: "1", status: "shipped" },
  ];
  const createOrderService = () => {
    const orderService = new OrderService(orders);
    vi.spyOn(orderService, "cancel");
    return orderService;
  };
  const call = (user: User, orderId: string) => ({
    user,
    params: { orderId },
  });

  it("客戶只能查自己的訂單，客服可以查任何人的", async () => {
    const controller = new OrderController(createOrderService());

    const own = createMockResponse();
    await controller.getOrder(call(tokens["may-token"], "a"), own);
    expect(own.status).toHaveBeenCalledWith(200);

    const others = createMockResponse();
    await controller.getOrder(call(tokens["may-token"], "b"), others);
    expect(others.status).toHaveBeenCalledWith(403);

    const staff = createMockResponse();
    await controller.getOrder(call(tokens["staff-token"], "b"), staff);
    expect(staff.status).toHaveBeenCalledWith(200);
  });

  it("客戶只能取消自己的訂單，客服可以取消任何人的", async () => {
    const orderService = createOrderService();
    const controller = new OrderController(orderService);

    const others = createMockResponse();
    await controller.cancelOrder(call(tokens["may-token"], "b"), others);
    expect(others.status).toHaveBeenCalledWith(403);
    expect(orderService.cancel).not.toHaveBeenCalled();

    const own = createMockResponse();
    await controller.cancelOrder(call(tokens["may-token"], "a"), own);
    expect(own.status).toHaveBeenCalledWith(204);

    const staff = createMockResponse();
    await controller.cancelOrder(call(tokens["staff-token"], "b"), staff);
    expect(staff.status).toHaveBeenCalledWith(204);
  });

  it("已出貨的訂單，本人和客服都不能取消", async () => {
    const controller = new OrderController(createOrderService());

    for (const token of ["may-token", "staff-token"]) {
      const response = createMockResponse();
      await controller.cancelOrder(call(tokens[token], "c"), response);
      expect(response.status).toHaveBeenCalledWith(409);
    }
  });
});

describe("授權放 service", () => {
  const orders: Order[] = [{ id: "a", userId: "1", status: "paid" }];
  const orderService = new OrderServiceWithAuth({
    findById: async (id: string) => orders.find(order => order.id === id),
  });
  const stranger: User = { id: "9", role: "customer" };

  it("查訂單和取消訂單，都是本人或客服", async () => {
    await expect(orderService.getOrder("a", stranger)).rejects.toThrow(
      "FORBIDDEN"
    );
    await expect(
      orderService.getOrder("a", tokens["staff-token"])
    ).resolves.toMatchObject({ id: "a" });
    await expect(orderService.cancelOrder("a", stranger)).rejects.toThrow(
      "FORBIDDEN"
    );
    await expect(
      orderService.cancelOrder("a", tokens["staff-token"])
    ).resolves.toMatchObject({ status: "cancelled" });
  });
});

describe("情境二：兩個入口共用 service 的授權", () => {
  const chatService = new ChatService({
    isMember: async (_roomId, userId) => userId === "1",
  });

  it("HTTP：token 正確才會進到 service", async () => {
    const request: any = { headers: { authorization: "Bearer may-token" } };
    const next = vi.fn();
    authenticate(request, createMockResponse(), next);
    expect(next).toHaveBeenCalled();
    await expect(
      chatService.sendMessage("room", request.user.id, "hi")
    ).resolves.toMatchObject({ text: "hi" });

    const response = createMockResponse();
    authenticate({ headers: {} }, response, vi.fn());
    expect(response.status).toHaveBeenCalledWith(401);
  });

  it("Socket：不是房間成員一樣會被擋", async () => {
    const socket: any = {
      handshake: { auth: { token: "staff-token" } },
      data: {},
    };
    authenticateSocket(socket, vi.fn());
    await expect(
      chatService.sendMessage("room", socket.data.userId, "hi")
    ).rejects.toThrow("FORBIDDEN");
  });
});
```

</details>

## 結論

只有單一個入口（例如 HTTP），就放 controller，有多個入口就放 service。沒有絕對的對錯，只是設計架構上的取捨，畢竟每個方案都有優點跟缺點。

當同一條規則開始重複出現，下一個問題就是[規則該寫在哪](/blog/posts/authorization-policy/)。
