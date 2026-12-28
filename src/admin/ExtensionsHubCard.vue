<template>
  <section class="at-card ext-hub">
    <div class="at-card-head">
      <h3 class="at-card-title"><UiIcon name="plug" :size="15" /> 邮箱、日历与外部扩展</h3>
      <nav class="at-seg" role="tablist">
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'mail' }" @click="switchTab('mail')"><UiIcon name="mail" :size="13" /> 邮箱集成</button>
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'calendar' }" @click="switchTab('calendar')"><UiIcon name="calendar" :size="13" /> 手机日历</button>
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'rana' }" @click="switchTab('rana')"><UiIcon name="star" :size="13" /> 收藏库 Rana</button>
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'mcp' }" @click="switchTab('mcp')"><UiIcon name="globe" :size="13" /> 远程 MCP / 预设</button>
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'skills' }" @click="switchTab('skills')"><UiIcon name="book" :size="13" /> 开放技能 <span class="at-seg-count">{{ enabledSkillsCount }}/{{ skills.length }}</span></button>
        <button type="button" class="at-seg-btn" :class="{ on: tab === 'skydive' }" @click="switchTab('skydive')"><UiIcon name="eye" :size="13" /> 视觉手眼</button>
      </nav>
    </div>

    <div v-if="tab === 'mcp'" class="ext-body">
      <p class="hint">
        支持远程 HTTP 与本机命令两种 MCP 服务。可直接选用下方内置模板，密钥仅保存在本机。
      </p>

      <div v-if="presets.length" class="preset-grid">
        <div v-for="p in presets" :key="p.id" class="preset-card" :class="{ active: activePresetId === p.id }">
          <div class="preset-top">
            <b>{{ p.name }}</b>
            <span class="mcp-tag">{{ p.transport === 'http' ? '远程 HTTP' : '本机 stdio' }}</span>
          </div>
          <p class="preset-desc">{{ p.summary }}</p>
          <div class="preset-foot">
            <button class="kb mini primary" @click="applyPreset(p)">填进下方表单</button>
            <a v-if="p.docsUrl" :href="p.docsUrl" target="_blank" rel="noreferrer" class="ext-link">接入说明</a>
          </div>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">服务器名称（ID）</span>
            <input class="tf-input" v-model="remoteId" placeholder="例如 feishu" />
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">接入方式</span>
            <select class="tf-input" v-model="remoteTransport">
              <option value="http">远程服务（HTTP）</option>
              <option value="stdio">本机命令</option>
            </select>
          </label>
        </div>

        <template v-if="remoteTransport === 'http'">
          <label class="tf-field">
            <span class="tf-label">远程 MCP 地址（公网需 https://，局域网设备可用 http://）</span>
            <input class="tf-input" v-model="remoteUrl" placeholder="https://mcp.feishu.cn/mcp" />
          </label>
          <div class="ext-row">
            <label class="tf-field" style="flex: 1">
              <span class="tf-label">鉴权请求头名称（可选）</span>
              <input class="tf-input" v-model="remoteHeaderKey" placeholder="Authorization" />
            </label>
            <label class="tf-field" style="flex: 2">
              <span class="tf-label">鉴权请求头值（只存本机，不回传）</span>
              <input class="tf-input" type="password" v-model="remoteHeaderVal" placeholder="Bearer <token>" />
            </label>
          </div>
        </template>

        <template v-else>
          <div class="ext-row">
            <label class="tf-field" style="flex: 1">
              <span class="tf-label">启动命令</span>
              <input class="tf-input" v-model="stdioCmd" placeholder="npx" />
            </label>
            <label class="tf-field" style="flex: 2">
              <span class="tf-label">启动参数（空格分隔）</span>
              <input class="tf-input" v-model="stdioArgs" placeholder="-y @larksuiteoapi/lark-mcp mcp" />
            </label>
          </div>
          <div v-for="(kv, idx) in stdioEnvs" :key="idx" class="ext-row">
            <input class="tf-input" style="flex: 1" v-model="kv.key" placeholder="环境变量名（如 LARK_APP_ID）" />
            <input class="tf-input" style="flex: 2" type="password" v-model="kv.val" placeholder="密钥值（仅存本机）" />
            <button class="kb mini" @click="stdioEnvs.splice(idx, 1)">删</button>
          </div>
          <div>
            <button class="kb mini" @click="stdioEnvs.push({ key: '', val: '' })">+ 添加环境变量</button>
          </div>
        </template>

        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected || !canInstallCustom" @click="installCustomMcp">测试并安装</button>
          <span v-if="mcpStatusNote" class="lm-note">{{ mcpStatusNote }}</span>
        </div>
      </div>

      <!-- 对外共享 Partita 上下文 MCP & Agent Skill（给 Claude Code / Codex / Cursor / Antigravity 用） -->
      <div class="ext-form">
        <div class="ext-bar" style="margin-bottom: 2px">
          <div>
            <b>共享 Partita 上下文给其他 AI 工具</b>
            <p class="hint" style="margin: 2px 0 0">
              通过只读 MCP 向 Claude Code、Codex、Cursor 等工具提供待办、记忆、人物与提醒信息（开启隐私模式后自动暂停）。
            </p>
          </div>
          <div class="ext-actions">
            <button type="button" class="kb mini" @click="loadPartitaContextMcpSnippet">{{ ctxMcpSnippet ? '刷新配置' : '查看接入配置' }}</button>
            <button v-if="ctxMcpSnippet" type="button" class="kb mini primary" @click="copyPartitaContextMcpSnippet">复制接入配置</button>
          </div>
        </div>
        <p v-if="ctxMcpNote" class="lm-note">{{ ctxMcpNote }}</p>
        <pre v-if="ctxMcpSnippet" class="preview-code">{{ ctxMcpSnippet }}</pre>
      </div>
    </div>

    <!-- 2. 开放 Agent Skills（SKILL.md 标准，跨 Claude Code / Codex / dsh 共用） -->
    <div v-if="tab === 'skills'" class="ext-body">
      <div class="ext-bar">
        <p class="hint" style="margin: 0">
          自动扫描本机技能目录与内置技能库。勾选后才启用，并可在内置助手与其他 AI 工具间共用。
        </p>
        <button class="kb mini" :disabled="!connected" @click="refreshSkills">↻ 重新扫描</button>
      </div>
      <p v-if="skillNote" class="lm-note">{{ skillNote }}</p>

      <div v-if="!skills.length" class="placeholder">暂未发现任何 SKILL.md 技能，可以在下方导入或粘贴社区技能。</div>
      <div v-else class="ext-list">
        <div v-for="s in skills" :key="s.id" class="ext-item">
          <div class="ext-item-head">
            <label class="ext-toggle">
              <input type="checkbox" :checked="s.enabled" @change="toggleSkill(s.id, !s.enabled)" />
              <b>{{ s.name }}</b>
            </label>
            <span class="mcp-tag">{{ s.sourceLabel }}</span>
            <span v-if="s.hasScripts" class="mcp-tag warn-tag">含脚本 ({{ s.scriptFiles.length }})</span>
            <span class="ext-dim">{{ s.bodyChars }} 字</span>
            <button v-if="s.managed" class="kb mini danger" @click="deleteSkill(s.id)">删除</button>
          </div>
          <p class="ext-desc">{{ s.description || '（无描述）' }}</p>
          <p v-if="s.warnings.length" class="mcp-warn"><UiIcon name="alert-triangle" :size="13" /> {{ s.warnings.join('；') }}</p>
          <p class="ext-path">{{ s.skillFile }}</p>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-bar" style="margin-bottom:2px">
          <span class="tf-label" style="margin:0">推荐文档技能（点击预览并检查风险后导入）</span>
        </div>
        <div class="preset-grid">
          <div v-for="rs in RECOMMENDED_SKILLS" :key="rs.slug" class="preset-card">
            <div class="preset-top">
              <b>{{ rs.name }}</b>
              <span class="mcp-tag">{{ rs.tag }}</span>
            </div>
            <p class="preset-desc">{{ rs.summary }}</p>
            <div class="preset-foot">
              <button type="button" class="kb mini primary" :disabled="!connected" @click="applyRecommendedSkill(rs)">预览并风险扫描</button>
              <a :href="rs.url" target="_blank" rel="noreferrer" class="ext-link">查看源码</a>
            </div>
          </div>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">导入社区 SKILL.md</span>
            <select class="tf-input" v-model="skillImportKind">
              <option value="github">GitHub 技能链接（只拉 SKILL.md 预览，不克隆）</option>
              <option value="folder">本机技能目录路径</option>
              <option value="paste">直接粘贴 SKILL.md 正文</option>
            </select>
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">自定义技能标识（可选）</span>
            <input class="tf-input" v-model="skillSlugHint" placeholder="例如 bili-summary" />
          </label>
        </div>
        <textarea
          v-if="skillImportKind === 'paste'"
          class="tf-input"
          rows="4"
          v-model="skillImportInput"
          placeholder="粘贴完整的 SKILL.md 内容（支持 YAML frontmatter）"
        />
        <input
          v-else
          class="tf-input"
          v-model="skillImportInput"
          :placeholder="skillImportKind === 'github' ? 'https://github.com/owner/repo/tree/main/skills/xxx' : 'E:\\path\\to\\my-skill'"
        />
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected || !skillImportInput.trim()" @click="previewSkill">先预览并做风险扫描</button>
        </div>

        <div v-if="skillPreview" class="preview-box">
          <div class="ext-item-head">
            <b>导入预览：{{ skillPreview.name }}</b>
            <span class="mcp-tag">{{ skillPreview.slug }}</span>
          </div>
          <p class="ext-desc">{{ skillPreview.description || '（无描述）' }}</p>
          <p v-if="skillPreview.warnings.length" class="mcp-warn"><UiIcon name="alert-triangle" :size="13" /> {{ skillPreview.warnings.join('；') }}</p>
          <pre class="preview-code">{{ skillPreview.bodyPreview }}</pre>
          <div class="ext-actions">
            <label class="ext-toggle"><input type="checkbox" v-model="skillImportEnable" /> 导入后立即启用</label>
            <button class="kb mini primary" @click="confirmImportSkill">确认导入桌宠技能库</button>
            <button class="kb mini" @click="skillPreview = null">取消</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 3. 手机系统日历（只读线索同步 + 预览确认写回） -->
    <div v-if="tab === 'calendar'" class="ext-body">
      <div class="ext-bar">
        <p class="hint" style="margin: 0">
          手机日历：读取 <b>{{ calReadable ? '已就绪' : '未就绪' }}</b> · 写入 <b>{{ calWritable ? '已支持' : '未就绪' }}</b>。日程会自动纳入每日小结并提前提醒，修改前需你确认。
        </p>
        <div class="ext-actions">
          <button class="kb mini" :disabled="!connected || !!personalBusy" @click="readPersonalSource('phone_calendar')">
            {{ personalBusy === 'phone_calendar' ? '读取中…' : '读取未来 7 天日程' }}
          </button>
          <button v-if="personalResult && personalResult.source === 'phone_calendar'" class="kb mini" @click="personalResult = null">收起</button>
          <button class="kb mini" :disabled="!connected" @click="refreshCalendar">↻ 刷新写回列表</button>
        </div>
      </div>
      <p v-if="calNote" class="lm-note">{{ calNote }}</p>
      <div v-if="personalResult && personalResult.source === 'phone_calendar'" class="preview-box">
        <p v-if="'error' in personalResult" class="mcp-warn" style="margin:0">{{ personalResult.error }}</p>
        <template v-else>
          <div class="ext-dim">未来 7 天只读日程（最多 50 条）</div>
          <p v-if="!personalResult.items.length" class="ext-desc">此时间范围内暂无日程记录。</p>
          <div v-else class="ext-list">
            <div v-for="e in personalResult.items" :key="e.id" class="ext-item compact">
              <div class="ext-item-head">
                <b>{{ e.title }}</b>
                <span class="ext-dim">
                  {{ e.allDay ? new Date(e.start).toISOString().slice(0, 10) + ' 全天' : fmtTime(e.start) + ' ～ ' + fmtTime(e.end) }}
                </span>
              </div>
            </div>
          </div>
        </template>
      </div>

      <div v-if="calPreviews.length" class="preview-list">
        <div v-for="p in calPreviews" :key="p.id" class="preview-box">
          <div class="ext-item-head">
            <b>{{ p.actionName }}</b>
            <span v-if="p.hardFloor" class="mcp-tag warn-tag">需确认</span>
          </div>
          <p class="ext-desc">{{ p.summary }}</p>
          <div class="kv-grid">
            <div v-for="(val, k) in p.fields" :key="k"><b>{{ k }}：</b>{{ val }}</div>
          </div>
          <p v-if="p.warnings.length" class="mcp-warn"><UiIcon name="alert-triangle" :size="13" /> {{ p.warnings.join('；') }}</p>
          <div class="ext-actions">
            <button class="kb mini primary" @click="confirmCalendar(p.id)">确认写入</button>
            <button class="kb mini" @click="cancelCalendar(p.id)">取消</button>
          </div>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">操作</span>
            <select class="tf-input" v-model="calOp">
              <option value="create">新建日程</option>
              <option value="update">改期 / 修改</option>
              <option value="delete">取消 / 删除</option>
            </select>
          </label>
          <label v-if="calOp !== 'create'" class="tf-field" style="flex: 2">
            <span class="tf-label">选择现有日程或填事件 ID</span>
            <input class="tf-input" v-model="calEventId" placeholder="点击下方日程自动填入" />
          </label>
        </div>
        <div v-if="calOp !== 'delete'" class="ext-row">
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">标题</span>
            <input class="tf-input" v-model="calTitle" placeholder="例如 项目评审" />
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">开始时间</span>
            <input class="tf-input" type="datetime-local" v-model="calStartLocal" />
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">结束时间</span>
            <input class="tf-input" type="datetime-local" v-model="calEndLocal" />
          </label>
        </div>
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected" @click="stageCalendar">生成变更预览</button>
        </div>
      </div>

      <div v-if="calItems.length" class="ext-list">
        <div v-for="e in calItems.slice(0, 12)" :key="e.id" class="ext-item compact">
          <div class="ext-item-head">
            <b>{{ e.title }}</b>
            <span class="ext-dim">{{ fmtTime(e.start) }} ～ {{ fmtTime(e.end) }}</span>
            <button class="kb mini" @click="pickCalendarForEdit(e, 'update')">改期</button>
            <button class="kb mini danger" @click="pickCalendarForEdit(e, 'delete')">删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 4. 邮箱集成（QQ / 163 / 自定义 SMTP·IMAP + Gmail 只读同步） -->
    <div v-if="tab === 'mail'" class="ext-body">
      <div class="ext-bar">
        <p class="hint" style="margin: 0">
          管理 QQ、163、自定义邮箱与 Gmail 只读同步。授权码仅存本机，发送邮件前均需逐封确认。
        </p>
        <button class="kb mini" :disabled="!connected" @click="refreshMail">↻ 刷新</button>
      </div>
      <p v-if="mailNote" class="lm-note">{{ mailNote }}</p>

      <!-- Gmail 只读同步卡片（由课和会页归位至统一邮箱集成） -->
      <div class="ext-form">
        <div class="ext-bar" style="margin-bottom: 2px">
          <div>
            <b>Gmail 只读同步</b>
            <p class="hint" style="margin: 2px 0 0">
              每 5 分钟同步摘要入见闻，未读明确请求进入待办确认（不改写、不代发邮件；如需首次授权可在终端执行 <code>npm run google:connect</code>）。
            </p>
          </div>
          <div class="ext-actions">
            <button class="kb mini primary" :disabled="!connected || !!personalBusy" @click="readPersonalSource('gmail')">
              {{ personalBusy === 'gmail' ? '同步中…' : '立即同步 Gmail' }}
            </button>
            <button v-if="personalResult && personalResult.source === 'gmail'" class="kb mini" @click="personalResult = null">收起</button>
          </div>
        </div>
        <template v-if="personalResult && personalResult.source === 'gmail'">
          <p v-if="'error' in personalResult" class="mcp-warn" style="margin:0">{{ personalResult.error }}</p>
          <template v-else>
            <p class="ext-dim" style="margin:0">
              近 14 天收件箱（最多 20 封）
              <template v-if="personalResult.syncedAt"> · {{ fmtTime(personalResult.syncedAt) }} 同步完成，新增 {{ personalResult.ingested }} 条见闻、{{ personalResult.offered }} 条待确认</template>
            </p>
            <p v-if="!personalResult.items.length" class="ext-desc">此时间范围内暂无 Gmail 邮件。</p>
            <div v-else class="ext-list">
              <div v-for="m in personalResult.items" :key="m.id" class="ext-item compact">
                <div class="ext-item-head">
                  <span v-if="m.unread" class="mcp-tag">未读</span>
                  <b>{{ m.subject }}</b>
                  <a :href="gmailMessageUrl(m.id)" target="_blank" rel="noopener noreferrer" class="ext-link">查看邮件</a>
                  <span class="ext-dim">{{ m.from }}{{ m.at ? ' · ' + fmtTime(m.at) : '' }}</span>
                </div>
                <p v-if="m.preview" class="ext-desc">{{ m.preview }}</p>
              </div>
            </div>
          </template>
        </template>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="ext-toggle"><input type="checkbox" v-model="mailForm.enabled" /> 启用邮箱扩展</label>
          <label class="ext-toggle"><input type="checkbox" v-model="mailForm.inboxSyncEnabled" /> 允许只读抓取收件箱线索</label>
        </div>
        <div class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">预设</span>
            <select class="tf-input" v-model="mailForm.preset">
              <option value="qq">QQ 邮箱</option>
              <option value="163">网易 163 邮箱</option>
              <option value="custom">自定义 SMTP / IMAP</option>
            </select>
          </label>
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">邮箱地址</span>
            <input class="tf-input" v-model="mailForm.email" placeholder="123456@qq.com" />
          </label>
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">授权码（{{ mailHasAuthCode ? '已保存，留空不改' : '未配置' }}）</span>
            <input class="tf-input" type="password" v-model="mailAuthInput" placeholder="QQ 邮箱 16 位授权码" />
          </label>
        </div>
        <div v-if="mailForm.preset === 'custom'" class="ext-row">
          <input class="tf-input" v-model="mailForm.smtpHost" placeholder="SMTP 主机" />
          <input class="tf-input" type="number" v-model.number="mailForm.smtpPort" placeholder="465" style="max-width: 90px" />
          <input class="tf-input" v-model="mailForm.imapHost" placeholder="IMAP 主机" />
          <input class="tf-input" type="number" v-model.number="mailForm.imapPort" placeholder="993" style="max-width: 90px" />
        </div>
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected" @click="saveMail">保存配置</button>
          <button class="kb mini" :disabled="!connected" @click="send({ type: 'test_mail_connection' })">测试连通性</button>
          <button class="kb mini" :disabled="!connected" @click="send({ type: 'sync_mail_inbox' })">立即抓取收件箱</button>
        </div>
      </div>

      <div v-if="mailPreviews.length" class="preview-list">
        <div v-for="p in mailPreviews" :key="p.id" class="preview-box">
          <div class="ext-item-head">
            <b>{{ p.actionName }}</b>
            <span v-if="p.hardFloor" class="mcp-tag warn-tag">不可撤回 · 需确认</span>
          </div>
          <div class="kv-grid">
            <div v-for="(val, k) in p.fields" :key="k"><b>{{ k }}：</b>{{ val }}</div>
          </div>
          <p v-if="p.warnings.length" class="mcp-warn"><UiIcon name="alert-triangle" :size="13" /> {{ p.warnings.join('；') }}</p>
          <div class="ext-actions">
            <button class="kb mini primary" @click="send({ type: 'mail_write_confirm', payload: { previewId: p.id } })">
              {{ p.hardFloor ? '我已核对，确认发送' : '确认存入草稿箱' }}
            </button>
            <button class="kb mini" @click="send({ type: 'mail_write_cancel', payload: { previewId: p.id } })">取消</button>
          </div>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">收件人（多个用逗号分隔）</span>
            <input class="tf-input" v-model="composeTo" placeholder="partner@example.com" />
          </label>
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">主题</span>
            <input class="tf-input" v-model="composeSubject" placeholder="邮件主题" />
          </label>
        </div>
        <textarea class="tf-input" rows="3" v-model="composeText" placeholder="邮件正文…" />
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected" @click="stageMail('draft')">预览 · 存入草稿箱</button>
          <button class="kb mini" :disabled="!connected" @click="stageMail('send')">预览 · 确认后发送</button>
        </div>
      </div>

      <div v-if="mailInbox.length" class="ext-list">
        <div class="ext-dim">近期收件箱摘要（最近同步：{{ mailLastSyncAt ? fmtTime(mailLastSyncAt) : '未同步' }}）</div>
        <div v-for="m in mailInbox.slice(0, 10)" :key="m.id" class="ext-item compact">
          <div class="ext-item-head">
            <span v-if="m.unread" class="mcp-tag">未读</span>
            <b>{{ m.subject }}</b>
            <span class="ext-dim">{{ m.from }} · {{ fmtTime(m.at) }}</span>
          </div>
          <p class="ext-desc">{{ m.preview }}</p>
        </div>
      </div>
    </div>

    <!-- 5. 收藏库 Rana（内置同机部署 + B站/抖音登录口 + 云端/外部直连） -->
    <div v-if="tab === 'rana'" class="ext-body">
      <div class="ext-bar">
        <p class="hint" style="margin: 0">
          当前通路：<b>{{ ranaRouteLabel }}</b>（状态：<b>{{ ranaState.ready ? '已就绪' : '待登录/未连接' }}</b>）·
          内置收藏库：<b>{{ ranaState.builtinStats.totalItems }}</b> 条（B站 {{ ranaState.builtinStats.bilibiliCount }} / 抖音 {{ ranaState.builtinStats.douyinCount }} / 日报 {{ ranaState.builtinStats.digestCount }}）
        </p>
        <button class="kb mini" :disabled="!connected" @click="refreshRana">↻ 刷新状态</button>
      </div>
      <p v-if="ranaNote" class="lm-note">{{ ranaNote }}</p>

      <!-- B站 / 抖音双平台登录口（Cookie 纯本机 AES-256-GCM 加密存放，永不回传前端、永不进仓库） -->
      <div class="preset-grid">
        <!-- B站登录口 -->
        <div class="preset-card" :class="{ active: ranaState.accounts.bilibili.loggedIn }">
          <div class="preset-top">
            <b>哔哩哔哩 (B站) 登录口</b>
            <span class="mcp-tag" :class="{ 'warn-tag': !ranaState.accounts.bilibili.loggedIn }">
              {{ ranaState.accounts.bilibili.loggedIn ? `已登录 · ${ranaState.accounts.bilibili.accountName}` : '未登录' }}
            </span>
          </div>
          <p class="preset-desc">
            {{ ranaState.accounts.bilibili.loggedIn
              ? `${ranaState.accounts.bilibili.expiresHint}${ranaState.accounts.bilibili.accountId ? ` · UID ${ranaState.accounts.bilibili.accountId}` : ''}`
              : '支持 B站官方二维码扫码登录（无需另装浏览器，免填密码），登录态加密仅存本机。' }}
          </p>
          <div v-if="ranaQr && ranaQr.qrDataUrl && (ranaQr.status === 'waiting' || ranaQr.status === 'scanned')" class="rana-qr-box">
            <img :src="ranaQr.qrDataUrl" alt="B站扫码登录二维码" class="rana-qr-img" />
            <div class="rana-qr-meta">
              <div class="ext-desc"><b>{{ ranaQr.status === 'scanned' ? '已扫码，请在手机确认登录' : '请打开手机哔哩哔哩 App 扫码' }}</b></div>
              <div class="ext-dim">{{ ranaQr.note }}</div>
              <div class="ext-actions" style="margin-top: 6px">
                <button class="kb mini" :disabled="!connected" @click="startBiliQr">刷新二维码</button>
                <button class="kb mini" :disabled="!connected" @click="cancelBiliQr">取消</button>
              </div>
            </div>
          </div>
          <div class="preset-foot">
            <button class="kb mini primary" :disabled="!connected" @click="startBiliQr">扫码登录 B 站</button>
            <button v-if="ranaState.accounts.bilibili.loggedIn" class="kb mini" :disabled="!connected" @click="ranaAuth('verify', 'bilibili')">核验登录态</button>
            <button v-if="ranaState.accounts.bilibili.loggedIn" class="kb mini danger" :disabled="!connected" @click="ranaAuth('logout', 'bilibili')">退出登录</button>
            <button class="kb mini" type="button" @click="showBiliCookieBox = !showBiliCookieBox">{{ showBiliCookieBox ? '收起 Cookie' : '手动导入' }}</button>
          </div>
          <div v-if="showBiliCookieBox" class="ext-row" style="margin-top: 4px">
            <input class="tf-input" type="password" v-model="biliCookieInput" placeholder="粘贴 B站 Cookie（需含 SESSDATA，保存后即清）" />
            <button class="kb mini primary" :disabled="!connected || !biliCookieInput.trim()" @click="submitRanaCookie('bilibili')">加密保存</button>
          </div>
        </div>

        <!-- 抖音登录口 -->
        <div class="preset-card" :class="{ active: ranaState.accounts.douyin.loggedIn }">
          <div class="preset-top">
            <b>抖音 (Douyin) 登录口</b>
            <span class="mcp-tag" :class="{ 'warn-tag': !ranaState.accounts.douyin.loggedIn }">
              {{ ranaState.accounts.douyin.loggedIn ? `已登录 · ${ranaState.accounts.douyin.accountName}` : '未登录' }}
            </span>
          </div>
          <p class="preset-desc">
            {{ ranaState.accounts.douyin.loggedIn
              ? `${ranaState.accounts.douyin.expiresHint}（已存 ${ranaState.accounts.douyin.cookieCount} 项加密字段）`
              : '点击下方拉起独立隔离登录窗口，在官方页面亲自扫码完成后点「获取登录态」即可接入。' }}
          </p>
          <div class="preset-foot">
            <button class="kb mini primary" :disabled="!connected" @click="ranaAuth('browser_open', 'douyin')">打开抖音登录窗口</button>
            <button class="kb mini" :disabled="!connected" @click="ranaAuth('browser_capture', 'douyin')">获取登录状态</button>
            <button class="kb mini" :disabled="!connected" @click="ranaAuth('browser_close', 'douyin')">关闭窗口</button>
            <button v-if="ranaState.accounts.douyin.loggedIn" class="kb mini danger" :disabled="!connected" @click="ranaAuth('logout', 'douyin')">退出登录</button>
            <button class="kb mini" type="button" @click="showDouyinCookieBox = !showDouyinCookieBox">{{ showDouyinCookieBox ? '收起 Cookie' : '手动导入' }}</button>
          </div>
          <div v-if="showDouyinCookieBox" class="ext-row" style="margin-top: 4px">
            <input class="tf-input" type="password" v-model="douyinCookieInput" placeholder="粘贴抖音 Cookie（含 sessionid/sid_tt，保存后即清）" />
            <button class="kb mini primary" :disabled="!connected || !douyinCookieInput.trim()" @click="submitRanaCookie('douyin')">加密保存</button>
          </div>
        </div>
      </div>

      <!-- 一键同步、日报与模式配置 -->
      <div class="ext-form">
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected" @click="syncBuiltinRanaNow">同步 B 站 / 抖音收藏</button>
          <button class="kb mini" :disabled="!connected" @click="ranaAuth('generate_digest')">生成今日收藏日报</button>
          <button class="kb mini" :disabled="!connected" @click="send({ type: 'test_rana_connection' })">测试连接</button>
          <button class="kb mini" :disabled="!connected || !ranaState.ready" @click="syncRanaNow">刷新知识整理</button>
        </div>

        <div class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">部署与连接方式</span>
            <select class="tf-input" v-model="ranaForm.mode">
              <option value="auto">自动（优先云端/外部，无服务器自动用内置同机部署）</option>
              <option value="builtin">内置本地运行（推荐，无需额外服务）</option>
              <option value="local">连接外部本机 Rana 服务</option>
              <option value="cloud">仅云端转发</option>
              <option value="off">关闭收藏库连接</option>
            </select>
          </label>
          <div class="ext-row" style="margin-top: 16px">
            <label class="ext-toggle"><input type="checkbox" v-model="ranaForm.builtinEnabled" /> 启用内置 Rana</label>
            <label class="ext-toggle"><input type="checkbox" v-model="ranaForm.builtinAutoSync" /> 每 6 小时后台同步</label>
            <label class="ext-toggle"><input type="checkbox" v-model="ranaForm.builtinAiNotes" /> 复用桌宠大模型生成笔记</label>
          </div>
        </div>

        <div v-if="ranaForm.mode === 'local' || ranaForm.mode === 'auto'" class="ext-row">
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">外部本机 Rana 地址（可选，自动检测 ~/.rana/config.json：{{ ranaState.detectedLocalFile ? '已发现' : '未发现' }}）</span>
            <input class="tf-input" v-model="ranaForm.localUrl" placeholder="http://127.0.0.1:8765" />
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">外部只读 X-Token（{{ ranaState.hasLocalToken ? '已保存，留空不改' : '走内置部署时无需填写' }}）</span>
            <input class="tf-input" type="password" v-model="ranaTokenInput" placeholder="仅接入外部 Rana 时填写" />
          </label>
          <label class="ext-toggle" style="margin-top: 18px">
            <input type="checkbox" v-model="ranaForm.autoReadFavsyncConfig" />
            自动读取 <code>~/.rana/config.json</code>
          </label>
        </div>

        <p class="hint" style="margin: 0">
          内置模式无需额外部署服务或重复填写密钥；登录状态加密保存在本机，隐私模式下暂停联网。
        </p>
        <div class="ext-actions">
          <button class="kb mini primary" :disabled="!connected" @click="saveRana">保存配置</button>
          <button v-if="ranaState.hasLocalToken" class="kb mini" :disabled="!connected" @click="clearRanaToken">清除外部 Token</button>
        </div>

        <div v-if="ranaFusion" class="ext-fusion-box">
          <div>
            <b>整理统计</b>：已沉淀知识 <b>{{ ranaFusion.total }}</b> 条（视频 {{ ranaFusion.videoCount }} / 文章 {{ ranaFusion.articleCount }} / 日报 {{ ranaFusion.digestCount }}）·
            联动视频热梗 <b>{{ ranaFusion.videoMemesLearned }}</b> 个 · 真实聊天语感样本 <b>{{ ranaFusion.toneSampleCount }}</b> 句
          </div>
          <div v-if="ranaFusion.topTopics.length" class="hint" style="margin: 2px 0 0">
            常见主题：{{ ranaFusion.topTopics.slice(0, 6).map((t) => `${t.topic}(${t.count})`).join(" · ") }}
          </div>
          <div v-if="ranaFusion.toneHabits.length" class="hint" style="margin: 2px 0 0">
            常用表达：{{ ranaFusion.toneHabits.join("｜") }}
          </div>
        </div>
      </div>
    </div>

    <!-- 6. MiniSkydive 深度联动（大脑 Partita + 规划 dsh + 丝滑视觉手眼） -->
    <div v-if="tab === 'skydive'" class="ext-body">
      <div class="ext-bar">
        <p class="hint" style="margin: 0">
          接入 <b>MiniSkydive</b> 为助手提供屏幕识别与点击能力，后台静默运行，受隐私模式与急停控制。
        </p>
        <button class="kb mini" :disabled="!connected" @click="refreshSkydive">↻ 刷新状态</button>
      </div>
      <p v-if="skydiveNote" class="lm-note">{{ skydiveNote }}</p>

      <div class="preset-grid">
        <div class="preset-card">
          <div class="preset-top"><b>本机安装</b><span class="mcp-tag">{{ skydiveState.installed ? '已检测到' : '未安装' }}</span></div>
          <p class="preset-desc">{{ skydiveState.installDir || '默认 %LOCALAPPDATA%\\Programs\\MiniSkydive' }}</p>
        </div>
        <div class="preset-card">
          <div class="preset-top"><b>助手与 MCP 联动</b><span class="mcp-tag">{{ skydiveState.dshInjected ? '已开启' : '未启用' }}</span></div>
          <p class="preset-desc">MCP 工具：{{ skydiveState.mcpConnected ? `已连通（${skydiveState.mcpToolCount} 项）` : '未连通' }}；开启后对话与助手可使用屏幕视觉操作。</p>
        </div>
        <div class="preset-card">
          <div class="preset-top"><b>后台实时引擎 (127.0.0.1:{{ skydiveState.daemonPort }})</b><span class="mcp-tag">{{ skydiveState.daemonOnline ? '在线' : '未启动' }}</span></div>
          <p class="preset-desc">{{ skydiveState.daemonOnline ? `模型：${skydiveState.daemonModel || '未配置'}（${skydiveState.daemonManagedByPartita ? '由本机托管' : '外部运行中'}）` : '未运行时仍可用基础截图与点击，启动后台引擎可解锁多步视觉委派。' }}</p>
        </div>
      </div>

      <div class="ext-form">
        <div class="ext-row">
          <label class="tf-field" style="flex: 2">
            <span class="tf-label">安装目录（留空自动探测默认位置）</span>
            <input class="tf-input" v-model="skydiveForm.installDir" placeholder="留空自动探测 %LOCALAPPDATA%\Programs\MiniSkydive" />
          </label>
          <label class="tf-field" style="flex: 1">
            <span class="tf-label">操控目标</span>
            <select class="tf-input" v-model="skydiveForm.target">
              <option value="auto">本机 Windows 桌面</option>
              <option value="phone">安卓手机（USB / 无线 ADB）</option>
            </select>
          </label>
        </div>
        <div class="ext-row">
          <label class="ext-toggle">
            <input type="checkbox" v-model="skydiveForm.autoStartDaemon" />
            开启时自动在后台启动引擎（不弹窗、不占用麦克风）
          </label>
        </div>
        <div class="ext-actions">
          <button
            v-if="!skydiveState.enabled"
            class="kb mini primary"
            :disabled="!connected || !skydiveState.installed"
            @click="toggleSkydiveDeepLink(true)"
          >
            开启联动
          </button>
          <button
            v-else
            class="kb mini danger"
            :disabled="!connected"
            @click="toggleSkydiveDeepLink(false)"
          >
            关闭深度联动
          </button>
          <button class="kb mini" :disabled="!connected || !skydiveState.installed" @click="runSkydiveAction(skydiveState.daemonOnline ? 'stop_daemon' : 'start_daemon')">
            {{ skydiveState.daemonOnline ? '停止后台引擎' : '启动后台引擎' }}
          </button>
          <button class="kb mini" :disabled="!connected || !skydiveState.daemonOnline" @click="runSkydiveAction('sync_chat_model')">
            同步对话模型
          </button>
          <button class="kb mini" :disabled="!connected || !skydiveState.daemonOnline" @click="runSkydiveAction('sync_vision_model')">
            同步视觉模型
          </button>
          <button class="kb mini danger" :disabled="!connected || !skydiveState.daemonOnline" @click="runSkydiveAction('emergency_stop')">
            立即停止
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { BRAIN_PORT, gmailMessageUrl } from "../../shared/protocol";
import type {
  AgentSkillView, ClientToServer, MailInboxItemView, McpPresetView, MiniSkydiveStatusView,
  PersonalSourceResultMsg, PhoneCalendarItem, RanaConfigView, RanaConnectionModeView, RanaQrSessionView, ServerToClient, SkillImportPreviewView, WritePreviewView,
} from "../../shared/protocol";
import UiIcon from "../components/UiIcon.vue";

const props = defineProps<{ connected: boolean }>();
const emit = defineEmits<{ (e: "send", msg: ClientToServer): void }>();
const send = (msg: ClientToServer) => emit("send", msg);

const tab = ref<"mcp" | "skills" | "calendar" | "mail" | "rana" | "skydive">("mail");

type PersonalSource = PersonalSourceResultMsg["payload"]["source"];
const personalResult = ref<PersonalSourceResultMsg["payload"] | null>(null);
const personalBusy = ref<PersonalSource | null>(null);
function readPersonalSource(source: PersonalSource) {
  if (!props.connected || personalBusy.value) return;
  personalResult.value = null;
  personalBusy.value = source;
  send({ type: "read_personal_source", payload: { source } });
}

const presets = ref<McpPresetView[]>([]);
const activePresetId = ref("");
const remoteId = ref("");
const remoteTransport = ref<"http" | "stdio">("http");
const remoteUrl = ref("");
const remoteHeaderKey = ref("Authorization");
const remoteHeaderVal = ref("");
const stdioCmd = ref("npx");
const stdioArgs = ref("");
const stdioEnvs = ref<Array<{ key: string; val: string }>>([]);
const mcpStatusNote = ref("");
const ctxMcpSnippet = ref("");
const ctxMcpNote = ref("");

async function loadPartitaContextMcpSnippet() {
  ctxMcpNote.value = "";
  try {
    const r = await fetch(`http://127.0.0.1:${BRAIN_PORT}/api/context-mcp/config-snippet`);
    const j = (await r.json()) as { ok?: boolean; claudeCodeOrCursorJson?: unknown; skillMarkdownPath?: string; error?: string };
    if (!j.ok) {
      ctxMcpNote.value = j.error || "获取失败";
      return;
    }
    ctxMcpSnippet.value = JSON.stringify(j.claudeCodeOrCursorJson, null, 2);
    ctxMcpNote.value = j.skillMarkdownPath ? `已生成配置，配套 Agent Skill 位于：${j.skillMarkdownPath}` : "已生成配置";
  } catch {
    ctxMcpNote.value = "暂未连上本机大脑 HTTP 接口，请确认 Partita 正在运行";
  }
}

async function copyPartitaContextMcpSnippet() {
  if (!ctxMcpSnippet.value) return;
  try {
    await navigator.clipboard.writeText(ctxMcpSnippet.value);
    ctxMcpNote.value = "已复制配置，粘贴到目标工具的 MCP 配置文件即可";
  } catch {
    ctxMcpNote.value = "复制失败，请手动选中下方 JSON 复制";
  }
}

const canInstallCustom = computed(() => {
  if (!remoteId.value.trim()) return false;
  return remoteTransport.value === "http" ? Boolean(remoteUrl.value.trim()) : Boolean(stdioCmd.value.trim());
});

function applyPreset(p: McpPresetView) {
  activePresetId.value = p.id;
  remoteId.value = p.suggestedId;
  remoteTransport.value = p.transport;
  if (p.transport === "http") {
    remoteUrl.value = p.url ?? "";
    const hdr = p.secretFields.find((f) => f.target === "header");
    remoteHeaderKey.value = hdr?.key ?? "Authorization";
    remoteHeaderVal.value = "";
  } else {
    stdioCmd.value = p.command ?? "npx";
    stdioArgs.value = (p.args ?? []).join(" ");
    stdioEnvs.value = p.secretFields.filter((f) => f.target === "env").map((f) => ({ key: f.key, val: "" }));
  }
  mcpStatusNote.value = `已载入模板「${p.name}」，补全凭据后点「测试并安装」`;
}

function installCustomMcp() {
  if (!canInstallCustom.value) return;
  if (remoteTransport.value === "http") {
    const headers: Record<string, string> = {};
    if (remoteHeaderKey.value.trim() && remoteHeaderVal.value.trim()) {
      headers[remoteHeaderKey.value.trim()] = remoteHeaderVal.value.trim();
    }
    send({
      type: "mcp_install",
      payload: {
        id: remoteId.value.trim(),
        transport: "http",
        url: remoteUrl.value.trim(),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(activePresetId.value ? { presetId: activePresetId.value } : {}),
      },
    });
    remoteHeaderVal.value = "";
  } else {
    const env: Record<string, string> = {};
    for (const kv of stdioEnvs.value) {
      if (kv.key.trim() && kv.val.trim()) env[kv.key.trim()] = kv.val.trim();
    }
    send({
      type: "mcp_install",
      payload: {
        id: remoteId.value.trim(),
        transport: "stdio",
        command: stdioCmd.value.trim(),
        args: stdioArgs.value.trim() ? stdioArgs.value.trim().split(/\s+/) : [],
        ...(Object.keys(env).length ? { env } : {}),
        ...(activePresetId.value ? { presetId: activePresetId.value } : {}),
      },
    });
    stdioEnvs.value = stdioEnvs.value.map((kv) => ({ key: kv.key, val: "" }));
  }
  mcpStatusNote.value = "正在测试连接并获取工具列表…";
}

const skills = ref<AgentSkillView[]>([]);
const skillNote = ref("");
const skillImportKind = ref<"github" | "folder" | "paste">("github");
const skillSlugHint = ref("");
const skillImportInput = ref("");
const skillPreview = ref<SkillImportPreviewView | null>(null);
const skillImportEnable = ref(true);
const enabledSkillsCount = computed(() => skills.value.filter((s) => s.enabled).length);

const RECOMMENDED_SKILLS = [
  {
    slug: "skydive-computer-use",
    name: "MiniSkydive 桌面 / 手机视觉操控",
    tag: "MiG-NJU 开源",
    summary: "配合 MiniSkydive MCP 使用：截图定位、精确点击输入、透明画布标注、委派多步桌面或安卓(ADB)任务。",
    url: "https://github.com/MiG-NJU/MiniSkydive/tree/main/plugin/skydive-computer-use/skills/skydive-computer-use",
  },
  {
    slug: "anthropic-pptx",
    name: "PPT 制作与视觉自检 (pptx)",
    tag: "Anthropic 官方",
    summary: "行业标杆 PPT 技能：支持模板改写、排版护栏与转图缩略图网格视觉自检防溢出。",
    url: "https://github.com/anthropics/skills/tree/main/skills/pptx",
  },
  {
    slug: "anthropic-docx",
    name: "Word 制作与 XML 审校 (docx)",
    tag: "Anthropic 官方",
    summary: "支持表格、目录、批注修订与版式校验，适合正式文档与报告生成。",
    url: "https://github.com/anthropics/skills/tree/main/skills/docx",
  },
  {
    slug: "anthropic-xlsx",
    name: "Excel 公式表格技能 (xlsx)",
    tag: "Anthropic 官方",
    summary: "强制用真实公式代替硬编码汇总、规范列宽与财务/数据表样式。",
    url: "https://github.com/anthropics/skills/tree/main/skills/xlsx",
  },
  {
    slug: "anthropic-pdf",
    name: "PDF 解析与生成 (pdf)",
    tag: "Anthropic 官方",
    summary: "支持文字/表格抽取、表单填写、合并拆分与排版生成。",
    url: "https://github.com/anthropics/skills/tree/main/skills/pdf",
  },
] as const;

function applyRecommendedSkill(rs: (typeof RECOMMENDED_SKILLS)[number]) {
  skillImportKind.value = "github";
  skillSlugHint.value = rs.slug;
  skillImportInput.value = rs.url;
  previewSkill();
}

function refreshSkills() { send({ type: "get_agent_skills" }); }
function toggleSkill(id: string, enabled: boolean) {
  send({ type: "set_agent_skill_enabled", payload: { id, enabled } });
}
function deleteSkill(id: string) {
  send({ type: "delete_agent_skill", payload: { id } });
}
function previewSkill() {
  skillPreview.value = null;
  skillNote.value = "正在解析并扫描风险…";
  send({
    type: "preview_agent_skill",
    payload: { kind: skillImportKind.value, content: skillImportInput.value.trim(), slugHint: skillSlugHint.value.trim() || undefined },
  });
}
function confirmImportSkill() {
  const p = skillPreview.value;
  if (!p) return;
  send({
    type: "import_agent_skill",
    payload: {
      slug: p.slug,
      ...(p.origin === "folder" ? { folderPath: p.sourceRef } : { rawMarkdown: p.rawMarkdown }),
      enable: skillImportEnable.value,
    },
  });
  skillPreview.value = null;
  skillImportInput.value = "";
  skillSlugHint.value = "";
}

const calItems = ref<PhoneCalendarItem[]>([]);
const calReadable = ref(false);
const calWritable = ref(false);
const calPreviews = ref<WritePreviewView[]>([]);
const calNote = ref("");
const calOp = ref<"create" | "update" | "delete">("create");
const calEventId = ref("");
const calTitle = ref("");
const calStartLocal = ref("");
const calEndLocal = ref("");

function refreshCalendar() { send({ type: "get_phone_calendar" }); }
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function pickCalendarForEdit(e: PhoneCalendarItem, op: "update" | "delete") {
  calOp.value = op;
  calEventId.value = e.id;
  calTitle.value = e.title;
  calStartLocal.value = toLocalInput(e.start);
  calEndLocal.value = toLocalInput(e.end);
}
function stageCalendar() {
  const start = calStartLocal.value ? Date.parse(calStartLocal.value) : undefined;
  const end = calEndLocal.value ? Date.parse(calEndLocal.value) : undefined;
  send({
    type: "calendar_write_preview",
    payload: {
      op: calOp.value,
      ...(calEventId.value.trim() ? { eventId: calEventId.value.trim() } : {}),
      ...(calTitle.value.trim() ? { title: calTitle.value.trim() } : {}),
      ...(Number.isFinite(start) ? { start } : {}),
      ...(Number.isFinite(end) ? { end } : {}),
    },
  });
}
function confirmCalendar(previewId: string) {
  send({ type: "calendar_write_confirm", payload: { previewId } });
}
function cancelCalendar(previewId: string) {
  send({ type: "calendar_write_cancel", payload: { previewId } });
}

const mailForm = reactive({
  enabled: false,
  preset: "qq" as "qq" | "163" | "custom",
  email: "",
  displayName: "",
  smtpHost: "smtp.qq.com",
  smtpPort: 465,
  imapHost: "imap.qq.com",
  imapPort: 993,
  draftsFolder: "Drafts",
  inboxSyncEnabled: true,
});
const mailHasAuthCode = ref(false);
const mailAuthInput = ref("");
const mailInbox = ref<MailInboxItemView[]>([]);
const mailLastSyncAt = ref(0);
const mailPreviews = ref<WritePreviewView[]>([]);
const mailNote = ref("");
const composeTo = ref("");
const composeSubject = ref("");
const composeText = ref("");

function refreshMail() { send({ type: "get_mail_state" }); }
function saveMail() {
  send({
    type: "save_mail_config",
    payload: {
      ...mailForm,
      ...(mailAuthInput.value.trim() ? { authCode: mailAuthInput.value.trim() } : {}),
    },
  });
  mailAuthInput.value = "";
}
function stageMail(mode: "draft" | "send") {
  const to = composeTo.value.split(/[,，;\s]+/).map((s) => s.trim()).filter(Boolean);
  send({
    type: "mail_write_preview",
    payload: { mode, to, subject: composeSubject.value.trim(), text: composeText.value },
  });
}

const ranaForm = reactive<{
  mode: RanaConnectionModeView;
  localUrl: string;
  autoReadFavsyncConfig: boolean;
  builtinEnabled: boolean;
  builtinAutoSync: boolean;
  builtinAiNotes: boolean;
}>({
  mode: "auto",
  localUrl: "http://127.0.0.1:8765",
  autoReadFavsyncConfig: true,
  builtinEnabled: true,
  builtinAutoSync: true,
  builtinAiNotes: true,
});
const emptyPlatformAuth = (platform: "bilibili" | "douyin") => ({
  platform,
  loggedIn: false,
  accountName: "",
  accountId: "",
  loginMethod: "none" as const,
  updatedAt: 0,
  verifiedAt: 0,
  expiresHint: "未登录",
  cookieCount: 0,
});
const ranaState = reactive<RanaConfigView>({
  mode: "auto",
  localUrl: "http://127.0.0.1:8765",
  hasLocalToken: false,
  autoReadFavsyncConfig: true,
  detectedLocalFile: false,
  builtinEnabled: true,
  builtinAutoSync: true,
  builtinAiNotes: true,
  builtinStats: {
    totalItems: 0,
    bilibiliCount: 0,
    douyinCount: 0,
    otherCount: 0,
    notedCount: 0,
    digestCount: 0,
    lastSyncAt: 0,
    lastError: "",
  },
  accounts: {
    bilibili: emptyPlatformAuth("bilibili"),
    douyin: emptyPlatformAuth("douyin"),
  },
  activeRoute: "none",
  ready: false,
});
const ranaTokenInput = ref("");
const ranaNote = ref("");
const ranaQr = ref<RanaQrSessionView | null>(null);
const showBiliCookieBox = ref(false);
const showDouyinCookieBox = ref(false);
const biliCookieInput = ref("");
const douyinCookieInput = ref("");
let biliQrPollTimer: number | null = null;

const ranaFusion = ref<{
  total: number;
  videoCount: number;
  articleCount: number;
  digestCount: number;
  videoMemesLearned: number;
  topTopics: { topic: string; count: number }[];
  lastSyncAt: number;
  toneSampleCount: number;
  toneHabits: string[];
} | null>(null);
const ranaRouteLabel = computed(() =>
  ranaState.activeRoute === "cloud"
    ? "云端加密转发"
    : ranaState.activeRoute === "builtin"
      ? "内置同机部署"
      : ranaState.activeRoute === "local"
        ? "外部本机直连"
        : "未连接",
);

function stopBiliQrPolling() {
  if (biliQrPollTimer !== null) {
    window.clearInterval(biliQrPollTimer);
    biliQrPollTimer = null;
  }
}
onBeforeUnmount(stopBiliQrPolling);

function refreshRana() { send({ type: "get_rana_state" }); }
function syncRanaNow() {
  ranaNote.value = "正在从 Rana 增量沉淀长期知识并扫描视频热梗…";
  send({ type: "sync_rana_knowledge" });
}
function syncBuiltinRanaNow() {
  ranaNote.value = "正在同步 B站/抖音收藏、整理笔记并沉淀语义知识与热梗…";
  send({ type: "rana_auth_action", payload: { action: "sync_builtin" } });
}
function startBiliQr() {
  stopBiliQrPolling();
  ranaNote.value = "正在请求 B站官方扫码二维码…";
  send({ type: "rana_auth_action", payload: { action: "bili_qr_start", platform: "bilibili" } });
}
function cancelBiliQr() {
  stopBiliQrPolling();
  ranaQr.value = null;
  send({ type: "rana_auth_action", payload: { action: "bili_qr_cancel", platform: "bilibili" } });
}
function ranaAuth(
  action: "browser_open" | "browser_capture" | "browser_close" | "verify" | "logout" | "generate_digest",
  platform?: "bilibili" | "douyin",
) {
  ranaNote.value = "执行中…";
  send({ type: "rana_auth_action", payload: { action, ...(platform ? { platform } : {}) } });
}
function submitRanaCookie(platform: "bilibili" | "douyin") {
  const raw = (platform === "bilibili" ? biliCookieInput.value : douyinCookieInput.value).trim();
  if (!raw) return;
  ranaNote.value = `正在校验并加密保存${platform === "bilibili" ? "B站" : "抖音"} Cookie…`;
  send({ type: "rana_auth_action", payload: { action: "import_cookie", platform, rawCookie: raw } });
  if (platform === "bilibili") {
    biliCookieInput.value = "";
    showBiliCookieBox.value = false;
  } else {
    douyinCookieInput.value = "";
    showDouyinCookieBox.value = false;
  }
}
function saveRana() {
  send({
    type: "save_rana_config",
    payload: {
      mode: ranaForm.mode,
      localUrl: ranaForm.localUrl.trim(),
      autoReadFavsyncConfig: ranaForm.autoReadFavsyncConfig,
      builtinEnabled: ranaForm.builtinEnabled,
      builtinAutoSync: ranaForm.builtinAutoSync,
      builtinAiNotes: ranaForm.builtinAiNotes,
      ...(ranaTokenInput.value.trim() ? { localToken: ranaTokenInput.value.trim() } : {}),
    },
  });
  ranaTokenInput.value = "";
}
function clearRanaToken() {
  send({ type: "save_rana_config", payload: { clearLocalToken: true } });
}

const skydiveState = reactive<MiniSkydiveStatusView>({
  enabled: false,
  installed: false,
  installDir: "",
  mcpCommand: "",
  daemonPort: 8790,
  target: "auto",
  autoStartDaemon: true,
  daemonOnline: false,
  daemonManagedByPartita: false,
  daemonUrl: "",
  daemonModel: "",
  daemonHasToken: false,
  mcpConnected: false,
  mcpToolCount: 0,
  dshInjected: false,
});
const skydiveForm = reactive<{ installDir: string; target: "auto" | "phone"; autoStartDaemon: boolean }>({
  installDir: "",
  target: "auto",
  autoStartDaemon: true,
});
const skydiveNote = ref("");

function refreshSkydive() { send({ type: "get_miniskydive_state" }); }
function toggleSkydiveDeepLink(enabled: boolean) {
  skydiveNote.value = enabled ? "正在开启联动…" : "正在关闭深度联动…";
  send({
    type: "set_miniskydive_deep_link",
    payload: {
      enabled,
      installDir: skydiveForm.installDir.trim(),
      target: skydiveForm.target,
      autoStartDaemon: skydiveForm.autoStartDaemon,
    },
  });
}
function runSkydiveAction(action: "start_daemon" | "stop_daemon" | "sync_vision_model" | "sync_chat_model" | "emergency_stop") {
  skydiveNote.value = "执行中…";
  send({ type: "miniskydive_action", payload: { action } });
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function switchTab(next: "mcp" | "skills" | "calendar" | "mail" | "rana" | "skydive") {
  tab.value = next;
  if (!props.connected) return;
  if (next === "skills") refreshSkills();
  if (next === "calendar") refreshCalendar();
  if (next === "mail") refreshMail();
  if (next === "rana") refreshRana();
  if (next === "skydive") refreshSkydive();
}

function refresh() {
  if (!props.connected) return;
  refreshSkills();
  refreshCalendar();
  refreshMail();
  refreshRana();
  refreshSkydive();
}

function handleMessage(msg: ServerToClient) {
  if (msg.type === "mcp") {
    if (msg.payload.presets) presets.value = msg.payload.presets;
    if (msg.payload.note) mcpStatusNote.value = msg.payload.note;
  } else if (msg.type === "agent_skills") {
    skills.value = msg.payload.skills;
    if (msg.payload.note) skillNote.value = msg.payload.note;
  } else if (msg.type === "agent_skill_preview") {
    if (msg.payload.ok && msg.payload.preview) {
      skillPreview.value = msg.payload.preview;
      skillNote.value = "";
    } else {
      skillNote.value = msg.payload.note || "预览失败";
    }
  } else if (msg.type === "phone_calendar_state") {
    calItems.value = msg.payload.items;
    calReadable.value = msg.payload.readable;
    calWritable.value = msg.payload.writable;
    calPreviews.value = msg.payload.pendingPreviews;
    if (msg.payload.note) calNote.value = msg.payload.note;
  } else if (msg.type === "mail_state") {
    Object.assign(mailForm, {
      enabled: msg.payload.config.enabled,
      preset: msg.payload.config.preset,
      email: msg.payload.config.email,
      displayName: msg.payload.config.displayName,
      smtpHost: msg.payload.config.smtpHost,
      smtpPort: msg.payload.config.smtpPort,
      imapHost: msg.payload.config.imapHost,
      imapPort: msg.payload.config.imapPort,
      draftsFolder: msg.payload.config.draftsFolder,
      inboxSyncEnabled: msg.payload.config.inboxSyncEnabled,
    });
    mailHasAuthCode.value = msg.payload.config.hasAuthCode;
    mailInbox.value = msg.payload.inbox;
    mailLastSyncAt.value = msg.payload.lastSyncAt;
    mailPreviews.value = msg.payload.pendingPreviews;
    if (msg.payload.note) mailNote.value = msg.payload.note;
  } else if (msg.type === "rana_state") {
    Object.assign(ranaState, msg.payload.config);
    if (msg.payload.config.builtinStats) Object.assign(ranaState.builtinStats, msg.payload.config.builtinStats);
    if (msg.payload.config.accounts) {
      Object.assign(ranaState.accounts.bilibili, msg.payload.config.accounts.bilibili);
      Object.assign(ranaState.accounts.douyin, msg.payload.config.accounts.douyin);
    }
    if (msg.payload.fusion) ranaFusion.value = msg.payload.fusion;
    Object.assign(ranaForm, {
      mode: msg.payload.config.mode,
      localUrl: msg.payload.config.localUrl,
      autoReadFavsyncConfig: msg.payload.config.autoReadFavsyncConfig,
      builtinEnabled: msg.payload.config.builtinEnabled,
      builtinAutoSync: msg.payload.config.builtinAutoSync,
      builtinAiNotes: msg.payload.config.builtinAiNotes,
    });
    if (msg.payload.qr !== undefined) {
      ranaQr.value = msg.payload.qr;
      const qr = msg.payload.qr;
      if (qr && qr.qrcodeKey && (qr.status === "waiting" || qr.status === "scanned")) {
        if (biliQrPollTimer === null) {
          const key = qr.qrcodeKey;
          biliQrPollTimer = window.setInterval(() => {
            if (!props.connected) return;
            send({ type: "rana_auth_action", payload: { action: "bili_qr_poll", platform: "bilibili", qrcodeKey: key } });
          }, 2500);
        }
      } else {
        stopBiliQrPolling();
      }
    }
    if (msg.payload.note) ranaNote.value = msg.payload.note;
  } else if (msg.type === "miniskydive_state") {
    Object.assign(skydiveState, msg.payload.status);
    skydiveForm.target = msg.payload.status.target;
    skydiveForm.autoStartDaemon = msg.payload.status.autoStartDaemon;
    if (msg.payload.note) skydiveNote.value = msg.payload.note;
  } else if (msg.type === "write_action_result") {
    if (msg.payload.channel === "calendar") calNote.value = msg.payload.detail;
    if (msg.payload.channel === "mail") mailNote.value = msg.payload.detail;
  } else if (msg.type === "personal_source_result") {
    personalResult.value = msg.payload;
    if (personalBusy.value === msg.payload.source) personalBusy.value = null;
  }
}

defineExpose({ handleMessage, refresh, setTab: switchTab });
</script>

<style scoped>
.ext-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.ext-body { display: flex; flex-direction: column; gap: 12px; margin-top: 10px; }
.preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 10px; }
.preset-card { border: 1px solid var(--border-subtle); background: var(--bg-elevated); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
.preset-card.active { border-color: var(--accent-border); background: var(--accent-soft); }
.preset-top, .preset-foot, .ext-bar, .ext-item-head, .ext-actions, .ext-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.preset-top, .ext-bar { justify-content: space-between; }
.preset-desc, .ext-desc { margin: 0; font-size: 12.5px; color: var(--text-secondary); line-height: 1.45; }
.ext-form { display: flex; flex-direction: column; gap: 10px; border: 1px solid var(--border-subtle); background: var(--bg-elevated); border-radius: 12px; padding: 12px 14px; }
.ext-form .tf-field { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 170px; }
.ext-form .tf-label { white-space: nowrap; font-size: 12px; color: var(--text-secondary); }
.ext-form .tf-input { width: 100%; box-sizing: border-box; }
.ext-list { display: flex; flex-direction: column; gap: 8px; }
.ext-item { border: 1px solid var(--border-subtle); background: var(--bg-elevated); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.ext-item.compact { padding: 8px 11px; }
.ext-toggle { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 13px; color: var(--text-primary); }
.ext-dim { font-size: 12px; color: var(--text-muted); }
.ext-path { margin: 0; font-size: 11px; color: var(--text-muted); word-break: break-all; }
.ext-link { font-size: 12px; color: var(--accent); text-decoration: underline; }
.warn-tag { background: color-mix(in srgb, var(--status-warn) 16%, transparent); color: var(--status-warn); }
.preview-box { border: 1px solid var(--accent-border); background: var(--bg-elevated); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 6px; }
.preview-list { display: flex; flex-direction: column; gap: 8px; }
.kv-grid { display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; color: var(--text-secondary); }
.preview-code { margin: 0; max-height: 160px; overflow: auto; font-size: 11.5px; padding: 10px; border-radius: 8px; background: var(--bg-input); border: 1px solid var(--border-subtle); color: var(--text-secondary); white-space: pre-wrap; }
.rana-qr-box { display: flex; align-items: center; gap: 12px; padding: 10px; border-radius: 10px; background: var(--bg-input); border: 1px solid var(--border-subtle); }
.rana-qr-img { width: 132px; height: 132px; border-radius: 8px; background: #ffffff; border: 1px solid var(--border-subtle); padding: 4px; flex-shrink: 0; }
.rana-qr-meta { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ext-fusion-box { margin-top: 6px; padding: 10px 12px; border-radius: 10px; background: var(--bg-surface); border: 1px solid var(--border-subtle); font-size: 12px; line-height: 1.6; color: var(--text-primary); }
</style>
