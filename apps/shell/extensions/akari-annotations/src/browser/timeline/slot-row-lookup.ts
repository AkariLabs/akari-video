/**
 * プレビューで選んだ仮枠カードの id から、タイムラインの木行（slot の葉 = 内部では
 * source.kind 'placeholder'）を引く。見つからない / 別種の行なら undefined。
 * ウィジェットを起こさずに検証できるよう、行の探索だけを純関数にしてある。
 */
export function findSlotTreeRow<R extends { id: string; sourceKind: string }>(
    rows: readonly R[],
    itemId: string
): R | undefined {
    return rows.find(row => row.id === itemId && row.sourceKind === 'placeholder');
}
