import { describe, expect, it } from "vitest";
import {
  architectureTextPair,
  bilingualArchitectureSummary,
  bilingualArchitectureText,
  localizedArchitectureModel,
  localizedArchitectureText
} from "../apps/desktop/src/shared/architecture-localization.js";

describe("desktop architecture localization", () => {
  it("selects one side of canonical bilingual architecture text", () => {
    expect(architectureTextPair("用户界面 || User interface")).toEqual({
      zh: "用户界面",
      en: "User interface"
    });
    expect(localizedArchitectureText("用户界面 || User interface", "zh-CN"))
      .toBe("用户界面");
    expect(localizedArchitectureText("用户界面 || User interface", "en-US"))
      .toBe("User interface");
    expect(localizedArchitectureText("PostgreSQL", "zh-CN")).toBe("PostgreSQL");
  });

  it("builds a complete bilingual relationship instead of mixing fragments", () => {
    expect(bilingualArchitectureSummary([
      "用户界面 || User interface",
      "读取 || Reads",
      "会话库 || Session store"
    ])).toBe("用户界面 读取 会话库 || User interface Reads Session store");
    expect(bilingualArchitectureText("工作区", "Workspace"))
      .toBe("工作区 || Workspace");
  });

  it("localizes every nested label in a LikeC4 model dump without mutating it", () => {
    const model = {
      elements: {
        app: {
          title: "用户界面 || User interface",
          description: { txt: "处理请求 || Handles requests" }
        }
      },
      relations: {
        reads: { title: "读取 || Reads" }
      },
      views: {
        index: {
          title: "工程全貌 || Project landscape",
          nodes: [{ title: "用户界面 || User interface" }],
          edges: [{ label: "读取 || Reads" }]
        }
      }
    };

    const english = localizedArchitectureModel(model, "en-US");

    expect(english.elements.app.title).toBe("User interface");
    expect(english.elements.app.description.txt).toBe("Handles requests");
    expect(english.relations.reads.title).toBe("Reads");
    expect(english.views.index.title).toBe("Project landscape");
    expect(english.views.index.nodes[0]?.title).toBe("User interface");
    expect(english.views.index.edges[0]?.label).toBe("Reads");
    expect(model.elements.app.title).toBe("用户界面 || User interface");
  });

  it("reloads a localized layout through the real LikeC4 model", async () => {
    const { LikeC4 } = await import(
      "../apps/desktop/node_modules/likec4/dist/index.mjs"
    );
    const { LikeC4Model } = await import(
      "../apps/desktop/node_modules/@likec4/core/dist/model/index.mjs"
    );
    const likec4 = await LikeC4.fromSource(`
      specification {
        element system
      }
      model {
        app = system '用户界面 || User interface' {
          description '处理请求 || Handles requests'
        }
        database = system '会话库 || Session store'
        app -> database '读取 || Reads'
      }
      views {
        view index {
          title '工程全貌 || Project landscape'
          include *
        }
      }
    `);
    const layouted = await likec4.layoutedModel();

    const english = LikeC4Model.fromDump(
      localizedArchitectureModel(layouted.$data, "en-US")
    );

    expect(english.element("app").title).toBe("User interface");
    expect(english.element("app").description.text).toBe("Handles requests");
    expect(english.view("index").titleOrId).toBe("Project landscape");
  });
});
