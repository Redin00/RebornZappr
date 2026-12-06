import { build } from "vite";
import { join as joinPath } from "path";
import { clone as gitClone } from "isomorphic-git";
import * as http from "isomorphic-git/http/node";
import * as fs from "fs";

const parseArgv = (argv) => {
    const result = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--')) {
            const [name, value] = arg.slice(2).split('=');
            result[name] = value || true;
        };
    };
    return result;
};
const argv = parseArgv(process.argv);

await build();

const localChannelsDir = joinPath(process.cwd(), "channels");
const distChannelsDir = joinPath(process.cwd(), "dist", "channels");

if (argv.bundleChannels === true) {
    const channelsBundleURL = argv.channelsURL ?? "https://github.com/ZapprTV/channels.git";

    if (channelsBundleURL.endsWith(".git")) {
        await gitClone({
            fs, http, dir: distChannelsDir, url: channelsBundleURL
        });

        await fs.promises.rm(joinPath(distChannelsDir, ".git"), { recursive: true, force: true });
    } else {
        await fs.promises.cp(joinPath(process.cwd(), channelsBundleURL), joinPath(process.cwd(), "dist", channelsBundleURL), {
            recursive: true,
            filter: (src) => !src.includes(".bak.")
        });
    };

    console.log("download dei channels terminato");
} else if (argv["no-bundle-channels"] !== true && fs.existsSync(localChannelsDir)) {
    await fs.promises.cp(localChannelsDir, distChannelsDir, {
        recursive: true,
        filter: (src) => !src.includes(".bak.") && !src.endsWith("node_modules")
    });
    console.log("copied local channels/ to dist/channels/");
}
