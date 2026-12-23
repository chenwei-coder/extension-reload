import { bundle } from './bundle.mjs';
import { failure } from './errors.mjs';
import { exclusive } from './project.mjs';

function recordedState({ state, current }) {
  if (state.pending) {
    return state.pending.build === current.build ? 'pending' : 'mismatch';
  }
  if (state.confirmed) return state.confirmed === current.build ? 'confirmed' : 'mismatch';
  return 'unrecorded';
}

/** 按重载的文件规则核对源码和当前副本，只读取已保存的浏览器回执。 */
export async function status(name) {
  return exclusive(name, (project) => {
    const { current } = project;
    let source;
    try {
      const next = bundle(project);
      source = { ok: true, version: next.version, sourceSha256: next.digest };
    } catch (error) {
      source = failure(error);
    }
    return {
      ok: true, project: name, id: project.id, sourcePath: project.source, extension: project.extension,
      source, copy: { version: current.version, build: current.build, sourceSha256: current.digest },
      sourceChanged: source.ok ? source.sourceSha256 !== current.digest : null,
      recordedBrowserState: recordedState(project),
    };
  }, { restorePrevious: false });
}
