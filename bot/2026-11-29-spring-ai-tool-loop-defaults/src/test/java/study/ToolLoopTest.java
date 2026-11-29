package study;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.IntFunction;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.ToolCallingAdvisor;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.chat.metadata.ChatGenerationMetadata;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.ChatOptions;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.model.tool.ToolCallDecision;
import org.springframework.ai.model.tool.ToolCallDecisions;
import org.springframework.ai.model.tool.ToolCallLimitBehavior;
import org.springframework.ai.model.tool.ToolCallingChatOptions;
import org.springframework.ai.model.tool.ToolCallingManager;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.function.FunctionToolCallback;
import org.springframework.ai.tool.metadata.ToolMetadata;
import reactor.core.publisher.Flux;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.*;

class ToolLoopTest {
    private static final String LIMIT = "toolCallLimitExceeded";
    private static final Map<String, Object> observations = new LinkedHashMap<>();
    private static final List<String> TOTAL_TOOLS = List.of("tickA", "tickB", "tickC", "tickD", "tickE");

    @AfterAll
    static void writeObservations() throws Exception {
        Path output = Path.of("results/observations.json");
        Files.createDirectories(output.getParent());
        JsonMapper.builder().build().writerWithDefaultPrettyPrinter()
                .writeValue(output.toFile(), new TreeMap<>(observations));
    }

    @Test
    void defaultPerToolCall() {
        defaultLimit("H1a", List.of("tick"), 40, false);
    }

    @Test
    void defaultPerToolStream() {
        defaultLimit("H1b", List.of("tick"), 40, true);
    }

    @Test
    void defaultTotalCall() {
        defaultLimit("H2", TOTAL_TOOLS, 150, false);
    }

    private void defaultLimit(String id, List<String> names, int limit, boolean stream) {
        Tools tools = new Tools();
        Object[] callbacks = names.stream().map(name -> tools.callback(name, false, false))
                .toArray();
        ScriptedModel model = new ScriptedModel(round ->
                request(round, names.get((round - 1) % names.size())));
        var spec = ChatClient.create(model).prompt().user("Run the tool loop").tools(callbacks);
        List<ChatResponse> replies;
        try {
            replies = stream ? spec.stream().chatResponse().collectList().block(Duration.ofSeconds(30))
                    : List.of(spec.call().chatResponse());
        }
        catch (RuntimeException ex) {
            observations.put(id, Map.of("callerException", error(ex), "counts", tools.snapshot(),
                    "modelCalls", model.calls()));
            throw ex;
        }

        var evidence = outcome(model, tools, replies.getLast());
        evidence.put("responseCount", replies.size());
        evidence.put("callerException", null);
        evidence.put("lastRequestedTool", model.lastReply.getResult().getOutput().getToolCalls().getFirst().name());
        evidence.put("lastPromptToolResults", toolResults(model.prompts.getLast()).size());
        evidence.put("modelSawLimitError", model.sawLimitError());
        evidence.put("managerProbeException", error(runAndCapture(() ->
                ToolCallingManager.builder().build().executeToolCalls(model.prompts.getLast(), model.lastReply))));
        evidence.put("countsAfterManagerProbe", tools.snapshot());
        observations.put(id, evidence);

        assertEquals(evidence.get("counts"), tools.snapshot());
        assertEquals(limit, tools.total());
        assertEquals(limit + 1, model.calls());
        assertEquals(limit, evidence.get("lastPromptToolResults"));
        assertFalse(model.sawLimitError());
        assertTrue(tools.counts.values().stream().allMatch(count -> count == limit / names.size()));
        assertEquals(1, replies.size());
        assertEquals(1, evidence.get("generationCount"));
        assertEquals(LIMIT, evidence.get("finishReason"));
        assertEquals("org.springframework.ai.model.tool.ToolCallLimitExceededException",
                ((Map<?, ?>) evidence.get("managerProbeException")).get("type"));
    }

    @Test
    void returnLimitErrorToModel() {
        Tools tools = new Tools();
        var manager = ToolCallingManager.builder().maxCallsPerTool(1)
                .onLimitExceeded(ToolCallLimitBehavior.RETURN_ERROR_RESPONSE).build();
        ScriptedModel model = new ScriptedModel(round ->
                round <= 2 ? request(round, "tick") : answer());
        ChatResponse reply = client(model, manager, tools.callback("tick", false, false))
                .prompt().user("Run and inspect the second result").call().chatResponse();
        var evidence = outcome(model, tools, reply);
        var lastResults = toolResults(model.prompts.getLast());
        evidence.put("lastToolResults", lastResults);
        evidence.put("modelSawLimitError", model.sawLimitError());
        observations.put("H3b", evidence);

        assertEquals(Map.of("tick", 1), tools.snapshot());
        assertEquals(3, model.calls());
        assertEquals(2, lastResults.size());
        assertEquals("2-tick", lastResults.getLast().id());
        assertTrue(lastResults.getLast().responseData().startsWith("Tool call limit (1) exceeded"));
        assertEquals("stop", evidence.get("finishReason"));
    }

    @Test
    void crossesStepThresholds() {
        Tools tools = new Tools();
        var manager = ToolCallingManager.builder().unlimitedCallsPerTool().unlimitedTotalToolCalls().build();
        ScriptedModel model = new ScriptedModel(round ->
                round <= 45 ? request(round, "tick") : answer());
        ChatResponse reply = client(model, manager, tools.callback("tick", false, false))
                .prompt().user("Run 45 tool steps").call().chatResponse();
        var evidence = outcome(model, tools, reply);
        evidence.put("executedToolSteps", List.copyOf(tools.steps));
        evidence.put("toolResultsSeenPerModelCall", model.prompts.stream()
                .map(prompt -> toolResults(prompt).size()).toList());
        observations.put("H4", evidence);

        assertEquals(45, tools.total());
        assertEquals(List.of(20, 21), tools.steps.subList(19, 21));
        assertEquals(List.of(40, 41), tools.steps.subList(39, 41));
        assertEquals(46, model.calls());
        assertEquals(45, toolResults(model.prompts.getLast()).size());
        assertEquals("stop", evidence.get("finishReason"));
    }

    @Test
    void approveWholeBatch() {
        approval(false);
    }

    @Test
    void denyBookingAndApproveStatus() {
        approval(true);
    }

    private void approval(boolean denyBook) {
        Tools tools = new Tools();
        var manager = ToolCallingManager.builder().build();
        // The ordinary tool comes first, so a sequential pause would leave a side effect.
        ScriptedModel model = new ScriptedModel(round ->
                round == 1 ? request(round, "status", "book") : answer());
        ChatClient client = client(model, manager, tools.callback("book", true, false),
                tools.callback("status", false, false));
        ChatResponse paused = client.prompt().user("Check status and book").call().chatResponse();
        var before = outcome(model, tools, paused);
        var keys = ToolCallDecisions.toolCallKeys(paused.getResult().getOutput());
        before.put("batchKeys", keys);
        before.put("awaitingKeys", ToolCallDecisions.awaitingDecision(paused));
        if (!denyBook) {
            observations.put("H5a", before);
        }

        var result = manager.executeToolCalls(model.prompts.getFirst(), paused, ToolCallDecisions.of(
                ToolCallDecision.allow(keys.getFirst()),
                denyBook ? ToolCallDecision.deny(keys.getLast()) : ToolCallDecision.allow(keys.getLast())));
        var afterDecision = tools.snapshot();
        ChatResponse resumed = client.prompt().messages(result.conversationHistory()).call().chatResponse();
        var evidence = outcome(model, tools, resumed);
        evidence.put("beforeDecision", before.get("counts"));
        evidence.put("afterDecision", afterDecision);
        var received = toolResults(model.prompts.getLast());
        evidence.put("resumedModelToolResults", received);
        observations.put(denyBook ? "H5c" : "H5b", evidence);

        assertEquals(List.of("1-status", "1-book"), keys);
        assertEquals(List.of("1-book"), before.get("awaitingKeys"));
        assertEquals(Map.of("book", 0, "status", 0), before.get("counts"));
        assertEquals(1, before.get("modelCalls"));
        assertEquals(Map.of("book", denyBook ? 0 : 1, "status", 1), afterDecision);
        assertEquals(afterDecision, tools.snapshot());
        assertEquals(2, model.calls());
        assertEquals(List.of("1-status", "1-book"), received.stream().map(ToolResponseMessage.ToolResponse::id).toList());
        assertEquals("\"status ran\"", received.getFirst().responseData());
        assertEquals(denyBook ? ToolCallDecision.DEFAULT_DENY_MESSAGE : "\"book ran\"",
                received.getLast().responseData());
    }

    @Test
    void directOnly() {
        returnDirect(false);
    }

    @Test
    void mixedDirectAndOrdinary() {
        returnDirect(true);
    }

    private void returnDirect(boolean mixed) {
        Tools tools = new Tools();
        String[] names = mixed ? new String[]{"direct", "status"} : new String[]{"direct"};
        ScriptedModel model = new ScriptedModel(round ->
                round == 1 ? request(round, names) : answer());
        ChatResponse reply = ChatClient.create(model).prompt().user("Run these tools")
                .tools(tools.callback("direct", false, true), tools.callback("status", false, false))
                .call().chatResponse();
        var evidence = outcome(model, tools, reply);
        var received = toolResults(model.prompts.getLast());
        evidence.put("lastModelToolResults", received);
        observations.put(mixed ? "H6b" : "H6a", evidence);

        assertEquals(Map.of("direct", 1, "status", mixed ? 1 : 0), tools.snapshot());
        assertEquals(mixed ? 2 : 1, model.calls());
        assertEquals(mixed ? List.of("direct", "status") : List.of(),
                received.stream().map(ToolResponseMessage.ToolResponse::name).toList());
        assertEquals(mixed ? "stop" : "returnDirect", evidence.get("finishReason"));
        if (!mixed) {
            assertEquals("\"direct ran\"", evidence.get("generationText"));
        }
    }

    @Test
    void rejectsTwoToolAdvisors() {
        ScriptedModel model = new ScriptedModel(round -> answer());
        var builder = ChatClient.builder(model)
                .defaultAdvisors(ToolCallingAdvisor.builder().build(), ToolCallingAdvisor.builder().build());
        String phase = "build";
        RuntimeException ex;
        try {
            ChatClient client = builder.build();
            phase = "firstCall";
            ex = runAndCapture(() -> client.prompt().user("Test duplicate advisors").call().chatResponse());
        }
        catch (RuntimeException buildError) {
            ex = buildError;
        }
        observations.put("H7", new TreeMap<>(Map.of("callerException", error(ex), "phase", phase, "modelCalls", model.calls())));
        assertInstanceOf(IllegalStateException.class, ex);
        assertTrue(ex.getMessage().contains("At most one ToolAdvisor"));
        assertEquals(0, model.calls());
    }

    private static ChatClient client(ScriptedModel model, ToolCallingManager manager, Object... callbacks) {
        return ChatClient.builder(model)
                .defaultAdvisors(ToolCallingAdvisor.builder().toolCallingManager(manager).build())
                .defaultTools(callbacks).build();
    }

    private static Map<String, Object> outcome(ScriptedModel model, Tools tools, ChatResponse reply) {
        Map<String, Object> evidence = new LinkedHashMap<>();
        evidence.put("modelCalls", model.calls());
        evidence.put("counts", tools.snapshot());
        evidence.put("generationCount", reply.getResults().size());
        evidence.put("finishReason", reply.getResult().getMetadata().getFinishReason());
        evidence.put("generationText", reply.getResult().getOutput().getText());
        return evidence;
    }

    private static RuntimeException runAndCapture(Runnable operation) {
        try {
            operation.run();
            return null;
        }
        catch (RuntimeException ex) {
            return ex;
        }
    }

    private static Map<String, String> error(RuntimeException ex) {
        if (ex == null) {
            return Map.of();
        }
        Map<String, String> details = new LinkedHashMap<>();
        details.put("type", ex.getClass().getName());
        details.put("message", String.valueOf(ex.getMessage()));
        return details;
    }

    private static List<ToolResponseMessage.ToolResponse> toolResults(Prompt prompt) {
        return prompt.getInstructions().stream().filter(ToolResponseMessage.class::isInstance)
                .map(ToolResponseMessage.class::cast).flatMap(message -> message.getResponses().stream()).toList();
    }

    private static ChatResponse request(int round, String... names) {
        var calls = Arrays.stream(names)
                .map(name -> new AssistantMessage.ToolCall(round + "-" + name, "function", name, "{}")).toList();
        return response(AssistantMessage.builder().content("").toolCalls(calls).build(), "tool_calls");
    }

    private static ChatResponse answer() {
        return response(new AssistantMessage("Script finished"), "stop");
    }

    private static ChatResponse response(AssistantMessage output, String finishReason) {
        return new ChatResponse(List.of(new Generation(output,
                ChatGenerationMetadata.builder().finishReason(finishReason).build())));
    }

    private static final class ScriptedModel implements ChatModel {
        private final IntFunction<ChatResponse> script;
        private final List<Prompt> prompts = new ArrayList<>();
        private ChatResponse lastReply;

        ScriptedModel(IntFunction<ChatResponse> script) {
            this.script = script;
        }

        @Override
        public ChatResponse call(Prompt prompt) {
            prompts.add(prompt);
            lastReply = script.apply(calls());
            return lastReply;
        }

        @Override
        public Flux<ChatResponse> stream(Prompt prompt) {
            return Flux.defer(() -> Flux.just(call(prompt)));
        }

        @Override
        public ChatOptions getOptions() {
            return ToolCallingChatOptions.builder().build();
        }

        int calls() {
            return prompts.size();
        }

        boolean sawLimitError() {
            return prompts.stream().flatMap(prompt -> toolResults(prompt).stream())
                    .anyMatch(result -> result.responseData().contains("tool call limit")
                            || result.responseData().contains("Tool call limit"));
        }
    }

    public record Input() {}

    private static final class Tools {
        private final Map<String, Integer> counts = new LinkedHashMap<>();
        private final List<Integer> steps = new ArrayList<>();

        ToolCallback callback(String name, boolean confirmation, boolean direct) {
            counts.put(name, 0);
            return FunctionToolCallback.builder(name, (Input input) -> {
                counts.merge(name, 1, Integer::sum);
                steps.add(steps.size() + 1);
                return name + " ran";
            }).description("Record execution of " + name).inputType(Input.class)
                    .toolMetadata(ToolMetadata.builder().requiresConfirmation(confirmation).returnDirect(direct).build())
                    .build();
        }

        Map<String, Integer> snapshot() {
            return new LinkedHashMap<>(counts);
        }

        int total() {
            return steps.size();
        }
    }
}
