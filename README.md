# NCT Seoul Map 23 · Week 4

当前代码已裁剪为前四周版本，不再包含路线集、公开/共享路线集、共享成员和编辑记录。

## 已保留功能

- Leaflet 地图和多地图源自动切换
- 地点 Marker、地点详情和 Naver Map 链接
- 成员、分队、分类和类型筛选
- 关键词搜索和别名匹配
- 地点收藏
- 每个地点可点赞并在详情页参与评论讨论
- 每个地点可单独上传、更换或移除图片
- “我的打卡清单”默认收起，点击收藏按钮后打开，桌面和手机通用
- 按中文、韩文或英文地址添加地点，自动识别大致经纬度
- 新地点保存到本浏览器并立即加入地图和搜索
- 注册、登录、找回问题和 Token 会话
- 公共交通路线规划
- 最近地铁站匹配
- Dijkstra 最短路径
- TSP 最近邻和 2-opt 优化
- 气候卡可用性标注

## 已移除

- 路线集
- 保存路线到路线集
- 公开/共享路线集
- 共享成员管理
- 编辑记录
- 随机抽卡、预设路线和打卡门票导出

## 启动

```powershell
cd D:\ANCT\nct-seoul-map-23
node server/server.js
```

浏览器打开：

```text
http://localhost:8092/
```

## 主要文件

```text
index.html              页面结构
css/style.css           基础样式
css/app.css             页面布局
css/neo.css             暗黑主题
css/route.css           路线规划样式
css/auth.css            登录和注册样式
css/custom-place.css    添加地点界面样式
css/place-images.css    地点图片显示样式
css/place-social.css    点赞和评论区样式
js/data.js              地点、成员和分队数据
js/transit.js           地铁网络和路线算法
js/app.js               地图、搜索、筛选、详情和路线交互
js/auth.js              注册、登录和会话
js/custom-places.js     地址识别和自定义地点
js/place-images.js      地点图片上传和本地保存
js/place-social.js      地点点赞和评论
server/server.js        Node.js 静态托管和认证 API
server/data/nct.sqlite  用户和会话数据库
```

## 账号接口

```text
POST /api/auth/register
POST /api/auth/login
GET  /api/auth/question
POST /api/auth/recover
GET  /api/auth/me
POST /api/auth/logout
```

数据库包含 `users`、`sessions`、`place_likes` 和 `place_comments`。


## 地点图片

- 公开页面图片由 `scripts/crawl-naver-images.js` 从 Naver 图片搜索采集。
- 每张图片保存缩略图地址、原图地址、搜索结果标题、原帖链接和权利说明。
- 图片版权归原发布者；复制与公开使用授权由项目维护者确认。
- 重新采集：`npm run images:crawl`。
- 网站详情页支持横向图片墙、原帖跳转、失效图片自动回退和用户本地上传。

## 路线集与共享

- 支持私密、公开、共享三种路线集。
- 支持新建路线、保存当前最优路线、载入和更新路线。
- 创建者可添加或移除共享成员；共享成员可共同编辑。
- 创建者和共享成员可查看编辑记录。
- 支持随机抽取打卡点。
