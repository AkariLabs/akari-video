import { PreferenceContribution, PreferenceService } from '@theia/core/lib/common/preferences';
import { CommandContribution, MenuContribution } from '@theia/core/lib/common';
import { ContainerModule } from '@theia/core/shared/inversify';
import { bindRootContributionProvider } from '@theia/core/lib/common/contribution-provider';
import { ContributionProvider } from '@theia/core/lib/common';
import { SettingsSectionBodyContributionSymbol, setSettingsSectionBodyProvider } from '../common/settings-section-body';
import {
    FrontendApplicationContribution,
    KeybindingContribution,
    OpenHandler,
    WebSocketConnectionProvider,
    WidgetFactory
} from '@theia/core/lib/browser';
import { WindowTitleContribution } from '@theia/core/lib/browser/window/window-title-service';
import { AkariHomeCommandContribution } from './akari-home-command-contribution';
import { AkariHomeContribution } from './akari-home-contribution';
import { LibraryMigrationNoticeContribution } from './library-migration-notice-contribution';
import { AkariModeSwitchContribution } from './akari-mode-switch-contribution';
import { AkariHomeWidget } from './akari-home-widget';
import { AkariUpdateToast } from './home/update-toast';
import { AkariProjectLauncherCommandContribution } from './akari-project-launcher-dialog';
import { AkariPreferenceContribution, AKARI_VIBE_PREVIEW_ENABLED } from './akari-preferences';
import { AkariLabHandoffHomeOpener, AkariLabHandoffOpenHandler } from './akari-lab-handoff-open-handler';
import { AkariSurfaceOpenHandler } from './akari-surface-open-handler';
import { AkariWelcomeWindowTitleContribution, AkariWelcomeWindowTitleUpdater } from './akari-welcome-window-title-contribution';
import { AkariNewProjectService, AKARI_NEW_PROJECT_SERVICE_PATH } from '../common/akari-new-project-protocol';

import { AkariSettingsCommandContribution } from './akari-settings-dialog';
import { AkariSettingsDialogStyleContribution } from './style/akari-settings-dialog-style';
import { AkariConnectionsService, AKARI_CONNECTIONS_SERVICE_PATH } from 'akari-shell-strip/lib/common/akari-connections-protocol';
import { AkariKitsService, AKARI_KITS_SERVICE_PATH } from '../common/akari-kits-protocol';
import { AkariNarrationEnginesService, AKARI_NARRATION_ENGINES_SERVICE_PATH } from '../common/narration-engines-protocol';
import { AkariOnboardingService, AKARI_ONBOARDING_SERVICE_PATH } from '../onboarding/protocol';
import { AkariSettingsMaintenanceService, AKARI_SETTINGS_MAINTENANCE_PATH } from '../common/settings-maintenance-protocol';
import { ProjectProgressService } from './home/project-progress';
import { bindHomeOneShell } from './akari-home-bindings';
import { bindChannelPanel } from './akari-channel-bindings';
import { bindTitleBar } from './akari-title-bar-bindings';
import { AkariChildLanguageService, AKARI_CHILD_LANGUAGE_PATH } from '../common/child-language-protocol';
import { AkariProjectStructureService, AKARI_PROJECT_STRUCTURE_PATH } from '../common/project-structure-protocol';
import { AkariSceneInspectionBandContribution } from './inspection-band-contribution';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(AkariProjectStructureService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_PROJECT_STRUCTURE_PATH)
    ).inSingletonScope();
    bind(AkariSceneInspectionBandContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AkariSceneInspectionBandContribution);
    bind(AkariChildLanguageService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_CHILD_LANGUAGE_PATH)
    ).inSingletonScope();
    bind(FrontendApplicationContribution).toDynamicValue(ctx => ({
        onStart: async () => {
            const value = window.localStorage.getItem('akari.ui.language');
            await ctx.container.get<AkariChildLanguageService>(AkariChildLanguageService)
                .setLanguage(value === 'ja' || value === 'en' ? value : 'auto');
        }
    })).inSingletonScope();
    // 1 枚の画面 v0（contract-2026-10-08-one-shell-v0 §2.4 / §3）: 進み具合 5 段と、レーンごとの束ね口。
    bind(ProjectProgressService).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ProjectProgressService);
    bindHomeOneShell(bind);
    bindChannelPanel(bind);
    bindTitleBar(bind, rebind);

    // 設定値が決まった時点と変更時に同期読み取り用の写しを更新する。書き手はここだけ。
    bind(FrontendApplicationContribution).toDynamicValue(context => ({
        onStart: async () => {
            const preferences = context.container.get<PreferenceService>(PreferenceService);
            await preferences.ready;
            const writeMirror = () => {
                try { window.localStorage.setItem(AKARI_VIBE_PREVIEW_ENABLED,
                    preferences.get<boolean>(AKARI_VIBE_PREVIEW_ENABLED, false) ? '1' : '0'); }
                catch { /* 保存不可ならプレビューは off 扱い。 */ }
            };
            writeMirror();
            preferences.onPreferenceChanged(change => {
                if (change.preferenceName === AKARI_VIBE_PREVIEW_ENABLED) writeMirror();
            });
        }
    })).inSingletonScope();
    bindRootContributionProvider(bind, SettingsSectionBodyContributionSymbol);
    bind(FrontendApplicationContribution).toDynamicValue(context => ({
        onStart: () => setSettingsSectionBodyProvider(
            context.container.getNamed(ContributionProvider, SettingsSectionBodyContributionSymbol)
        )
    })).inSingletonScope();
    bind(AkariOnboardingService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_ONBOARDING_SERVICE_PATH)
    ).inSingletonScope();
    bind(AkariNarrationEnginesService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_NARRATION_ENGINES_SERVICE_PATH)
    ).inSingletonScope();
    bind(AkariConnectionsService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_CONNECTIONS_SERVICE_PATH)
    ).inSingletonScope();
    bind(AkariKitsService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_KITS_SERVICE_PATH)
    ).inSingletonScope();
    bind(AkariSettingsMaintenanceService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_SETTINGS_MAINTENANCE_PATH)
    ).inSingletonScope();
    bind(AkariSettingsCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(AkariSettingsCommandContribution);
    bind(AkariSettingsDialogStyleContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AkariSettingsDialogStyleContribution);
    bind(LibraryMigrationNoticeContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(LibraryMigrationNoticeContribution);

    bind(AkariModeSwitchContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AkariModeSwitchContribution);
    bind(CommandContribution).toService(AkariModeSwitchContribution);
    bind(MenuContribution).toService(AkariModeSwitchContribution);

    bind(AkariPreferenceContribution).toSelf().inSingletonScope();
    bind(PreferenceContribution).toService(AkariPreferenceContribution);

    // F5/U5: 専用バックエンドサービスへの RPC プロキシ（akari-project 拡張の既存
    // サービスとパスを共有すると channel 二重 open で恒久ハングするため専用パスにした
    // 経緯は common/akari-new-project-protocol.ts のコメント参照）。
    bind(AkariNewProjectService).toDynamicValue(ctx =>
        WebSocketConnectionProvider.createProxy(ctx.container, AKARI_NEW_PROJECT_SERVICE_PATH)
    ).inSingletonScope();

    // U1（task 2026-08-03-home-v5-terms）: ウィンドウタイトルへ「(<作業場名>)」を
    // 付加していた AkariWindowTitleContribution / AkariCurrentLocationHolder は
    // 「作業場」という語を UI から追放する裁定にあわせて撤去した
    // （旧 F6 の現在地表示は状態バッジ・renderStatusBadge に置き換え済み）。

    bind(AkariUpdateToast).toSelf().inSingletonScope();
    bind(AkariHomeWidget).toSelf();
    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: AkariHomeWidget.ID,
        createWidget: () => ctx.container.get(AkariHomeWidget)
    })).inSingletonScope();
    bind(AkariHomeContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AkariHomeContribution);

    // v4 ミニマル化（task 2026-08-02-home-v4-minimal）: ホームから撤去した
    // 進め方フォームの開く経路をコマンド 1 個として残す（裁定 R2）。
    // 2026-08-07: File メニューの「新規プロジェクト作成」もここへ寄せたため
    // MenuContribution も同じクラスから供給する。
    bind(AkariHomeCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(AkariHomeCommandContribution);
    bind(MenuContribution).toService(AkariHomeCommandContribution);
    bind(KeybindingContribution).toService(AkariHomeCommandContribution);
    bind(AkariLabHandoffHomeOpener).toService(AkariHomeCommandContribution);
    bind(AkariLabHandoffOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(AkariLabHandoffOpenHandler);

    // プロジェクト・ランチャーの手動再表示コマンド（task 2026-08-17-home-launcher-popup・
    // 正本 §3.2「手動再表示」）。ダイアログ自体は akari-project-launcher-dialog.ts が持つ。
    bind(AkariProjectLauncherCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(AkariProjectLauncherCommandContribution);

    // F11（task 2026-08-05-welcome-screen）: 未選択時のウィンドウタイトルを
    // 「AKARI Video」だけにする（実測: Theia 既定の macOS テンプレートのままだと
    // 「ホーム」になってしまう。akari-welcome-window-title-contribution.ts 参照）。
    bind(AkariWelcomeWindowTitleContribution).toSelf().inSingletonScope();
    bind(WindowTitleContribution).toService(AkariWelcomeWindowTitleContribution);
    bind(AkariWelcomeWindowTitleUpdater).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AkariWelcomeWindowTitleUpdater);

    bind(AkariSurfaceOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(AkariSurfaceOpenHandler);
    bind(FrontendApplicationContribution).toService(AkariSurfaceOpenHandler);
});
