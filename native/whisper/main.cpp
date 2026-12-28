// Speech to text for Consilium: the protocol is described in src/voice/engine.ts.
#include "whisper.h"

#include <algorithm>
#include <cstdio>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

static std::string quoted(const std::string & text) {
    std::string out = "\"";
    for (const unsigned char c : text) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += static_cast<char>(c);
        } else if (c < 0x20) {
            char code[8];
            std::snprintf(code, sizeof code, "\\u%04x", c);
            out += code;
        } else {
            out += static_cast<char>(c);
        }
    }
    return out + "\"";
}

static void reply(const std::string & line) {
    std::cout << line << std::endl;
}

// Only the two languages of the app: with a free choice Whisper takes some Ukrainian speech for a neighbouring language.
static const char * language(whisper_context * ctx, int threads) {
    std::vector<float> probs(whisper_lang_max_id() + 1, 0.0f);
    if (whisper_lang_auto_detect(ctx, 0, threads, probs.data()) < 0) return "uk";
    return probs[whisper_lang_id("en")] > probs[whisper_lang_id("uk")] ? "en" : "uk";
}

int main(int argc, char ** argv) {
    if (argc != 2) {
        reply("{\"error\":\"usage: consilium-whisper <model file>\"}");
        return 2;
    }
    whisper_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    whisper_context * ctx = whisper_init_from_file_with_params(argv[1], whisper_context_default_params());
    if (!ctx) {
        reply("{\"error\":\"the model could not be loaded\"}");
        return 1;
    }
    const int threads = std::max(1, std::min(4, static_cast<int>(std::thread::hardware_concurrency())));
    reply("{\"ready\":true}");

    std::string header;
    while (std::getline(std::cin, header)) {
        int id = 0;
        unsigned count = 0;
        if (std::sscanf(header.c_str(), "{\"id\":%d,\"samples\":%u}", &id, &count) != 2) return 3;
        std::vector<float> samples(count);
        std::cin.read(reinterpret_cast<char *>(samples.data()), static_cast<std::streamsize>(count) * 4);
        if (!std::cin) break;
        const std::string start = "{\"id\":" + std::to_string(id);

        whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.n_threads = threads;
        params.print_progress = params.print_realtime = params.print_timestamps = params.print_special = false;
        params.suppress_nst = true;
        params.no_context = true;
        params.language = whisper_pcm_to_mel(ctx, samples.data(), static_cast<int>(count), threads) == 0 ? language(ctx, threads) : "uk";
        if (whisper_full(ctx, params, samples.data(), static_cast<int>(count)) != 0) {
            reply(start + ",\"error\":\"recognition failed\"}");
            continue;
        }
        std::string text;
        for (int i = 0; i < whisper_full_n_segments(ctx); i++) {
            if (whisper_full_get_segment_no_speech_prob(ctx, i) < 0.6f) text += whisper_full_get_segment_text(ctx, i);
        }
        reply(start + ",\"text\":" + quoted(text) + "}");
    }
    whisper_free(ctx);
    return 0;
}
