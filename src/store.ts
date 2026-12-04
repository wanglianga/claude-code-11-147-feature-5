import {
  ConfirmedRecord,
  Container,
  CargoItem,
  Placement,
  ProjectState,
  SearchRecord,
  ValidationRecord,
} from './types';
import { historicizeConfirmations } from './identity/evidence';
import {
  IdentityState,
  ObservedSlot,
  RecommendStrategy,
  ScanSimulator,
} from './identity/types';

/**
 * 应用状态与整笔撤销：每个可撤销动作把修改前的整个 ProjectState 压入 past，
 * 撤销/重做整体恢复，不做字段级合并。
 */
export interface AppState {
  project: ProjectState;
  past: ProjectState[];
  future: ProjectState[];
}

export type Action =
  | { type: 'project/replace'; project: ProjectState } // 新建/载入/导入：清空历史
  | { type: 'project/rename'; name: string }
  | { type: 'container/set'; container: Container }
  | { type: 'cargo/add'; item: CargoItem }
  | { type: 'cargo/update'; id: string; patch: Partial<Omit<CargoItem, 'id'>> }
  | { type: 'cargo/remove'; id: string }
  | { type: 'placement/add'; cargoId: string }
  | { type: 'placement/set'; cargoId: string; patch: Partial<Omit<Placement, 'cargoId'>>; transient?: boolean }
  | { type: 'placement/remove'; cargoId: string }
  | { type: 'draft/set'; placements: Placement[] }
  | { type: 'history/checkpoint' } // 拖拽开始时压栈一次，使整次拖拽成为一笔撤销
  | { type: 'validate/record'; record: ValidationRecord }
  | { type: 'confirm/record'; record: ConfirmedRecord }
  | { type: 'search/record'; record: SearchRecord }
  | { type: 'identity/freeze'; plan: IdentityState['plan'] }
  | { type: 'identity/slots/replace'; slots: ObservedSlot[] }
  | { type: 'identity/replace'; identity: IdentityState }
  | { type: 'identity/strategy'; strategy: RecommendStrategy }
  | { type: 'identity/start'; coord: number }
  | { type: 'identity/simulator'; simulator: ScanSimulator | null }
  | {
      type: 'identity/load-scene';
      cargo: CargoItem[];
      placements: Placement[];
      container: Container;
      identity: IdentityState;
    }
  | { type: 'undo' }
  | { type: 'redo' };

const HISTORY_LIMIT = 100;

function commit(state: AppState, project: ProjectState): AppState {
  const past = [...state.past, state.project];
  if (past.length > HISTORY_LIMIT) past.shift();
  return { project, past, future: [] };
}

export function reducer(state: AppState, action: Action): AppState {
  const p = state.project;
  switch (action.type) {
    case 'project/replace':
      return { project: action.project, past: [], future: [] };

    case 'project/rename':
      return commit(state, { ...p, name: action.name });

    case 'container/set':
      return commit(state, { ...p, container: action.container, cargoVersion: p.cargoVersion + 1 });

    case 'cargo/add':
      return commit(state, { ...p, cargo: [...p.cargo, action.item], cargoVersion: p.cargoVersion + 1 });

    case 'cargo/update':
      // 改重量/姿态/尺寸等都会抬高货源版本，使旧校验与确认资格失效
      return commit(state, {
        ...p,
        cargo: p.cargo.map((c) => (c.id === action.id ? { ...c, ...action.patch, id: c.id } : c)),
        cargoVersion: p.cargoVersion + 1,
      });

    case 'cargo/remove': {
      // 其余摆放的 supportId 若指向被删箱则保持悬空，由校验整组显示违规，不暗中改写
      return commit(state, {
        ...p,
        cargo: p.cargo.filter((c) => c.id !== action.id),
        cargoVersion: p.cargoVersion + 1,
        draft: p.draft.filter((pl) => pl.cargoId !== action.id),
        draftVersion: p.draftVersion + 1,
      });
    }

    case 'placement/add': {
      if (p.draft.some((pl) => pl.cargoId === action.cargoId)) return state;
      const item = p.cargo.find((c) => c.id === action.cargoId);
      if (!item) return state;
      const placement: Placement = {
        cargoId: action.cargoId,
        pos: [0, 0, 0],
        orientation: item.allowedOrientations[0],
        supportId: null,
      };
      return commit(state, { ...p, draft: [...p.draft, placement], draftVersion: p.draftVersion + 1 });
    }

    case 'placement/set': {
      const draft = p.draft.map((pl) => (pl.cargoId === action.cargoId ? { ...pl, ...action.patch, cargoId: pl.cargoId } : pl));
      const next = { ...p, draft, draftVersion: p.draftVersion + 1 };
      // transient（拖拽中）不新增历史；拖拽开始时的 checkpoint 已保证整笔可撤销
      return action.transient ? { ...state, project: next } : commit(state, next);
    }

    case 'placement/remove':
      return commit(state, {
        ...p,
        draft: p.draft.filter((pl) => pl.cargoId !== action.cargoId),
        draftVersion: p.draftVersion + 1,
      });

    case 'draft/set':
      return commit(state, { ...p, draft: action.placements, draftVersion: p.draftVersion + 1 });

    case 'history/checkpoint': {
      const past = [...state.past, state.project];
      if (past.length > HISTORY_LIMIT) past.shift();
      return { ...state, past, future: [] };
    }

    case 'validate/record':
      return commit(state, { ...p, validation: action.record });

    case 'confirm/record':
      return commit(state, { ...p, confirmed: action.record, validation: {
        cargoVersion: action.record.cargoVersion,
        draftVersion: action.record.draftVersion,
        ranAt: action.record.confirmedAt,
        ok: true,
        violationCount: 0,
      } });

    case 'search/record':
      return { ...state, project: { ...p, searchRecord: action.record } };

    case 'identity/freeze': {
      // 重新冻结：抬升计划版本，旧确认整组历史化；证据保留，由 reconcile 按指纹判定能否复用
      const before = p.identity;
      const now = new Date().toISOString();
      const historicized = historicizeConfirmations(before, 'plan-changed', now);
      const newBoxIds = new Set((action.plan?.boxes ?? []).map((b) => b.fullId));
      const simStale =
        before.simulator !== null &&
        Object.values(before.simulator.groundTruth).some((id) => !newBoxIds.has(id));
      const identity: IdentityState = {
        ...historicized,
        plan: action.plan,
        planVersion: before.planVersion + 1,
        simulator: simStale ? null : before.simulator,
      };
      return commit(state, { ...p, identity });
    }

    case 'identity/slots/replace': {
      // 观测改动：抬升观测版本，旧确认历史化；证据按同槽身份/标签指纹复用，否则标记过期
      const now = new Date().toISOString();
      const historicized = historicizeConfirmations(p.identity, 'observation-changed', now);
      const slotIds = new Set(action.slots.map((s) => s.slotId));
      const simStale =
        historicized.simulator !== null &&
        Object.keys(historicized.simulator.groundTruth).some((sid) => !slotIds.has(sid));
      const identity: IdentityState = {
        ...historicized,
        slots: action.slots,
        observationVersion: historicized.observationVersion + 1,
        simulator: simStale ? null : historicized.simulator,
      };
      return commit(state, { ...p, identity });
    }

    case 'identity/replace':
      return commit(state, { ...p, identity: action.identity });

    case 'identity/strategy':
      return commit(state, { ...p, identity: { ...p.identity, strategy: action.strategy } });

    case 'identity/start': {
      const identity: IdentityState = {
        ...p.identity,
        startCoord: action.coord,
        currentCoord: action.coord,
        route: [{ slotId: null, coord: action.coord, seq: null }],
      };
      return commit(state, { ...p, identity });
    }

    case 'identity/simulator':
      return commit(state, { ...p, identity: { ...p.identity, simulator: action.simulator } });

    case 'identity/load-scene': {
      // 单笔载入样例/场景：基础清单、三维货位与核对态一起替换，便于整笔撤销
      const next: ProjectState = {
        ...p,
        container: action.container,
        cargo: action.cargo,
        cargoVersion: p.cargoVersion + 1,
        draft: action.placements,
        draftVersion: p.draftVersion + 1,
        validation: null,
        confirmed: null,
        identity: action.identity,
      };
      return commit(state, next);
    }

    case 'undo': {
      if (state.past.length === 0) return state;
      const prev = state.past[state.past.length - 1];
      return { project: prev, past: state.past.slice(0, -1), future: [state.project, ...state.future] };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return { project: next, past: [...state.past, state.project], future: rest };
    }

    default:
      return state;
  }
}

export function initAppState(project: ProjectState): AppState {
  return { project, past: [], future: [] };
}
